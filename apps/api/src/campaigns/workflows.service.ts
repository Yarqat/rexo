import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type CampaignWorkflowStep, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { badRequest, conflict, forbidden, notFound, tooManyRequests, unprocessable, validationFailed } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import type { DnsRecordResult } from '../domains/dns-health.service';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import type { PreviewCampaignDto, TestSendDto, TestSendResultDto } from './campaigns.dto';
import { designUpdate, storedDesign } from './design';
import { sendingAllowed } from './engine.service';
import { normalizeEmail } from './lib/addresses';
import { mergeTags, renderFor } from './lib/render';
import { eligibleWhere, storedRule } from './lib/segments';
import { SmtpError } from './lib/smtp';
import {
  type CheckContext,
  cleanTrigger,
  describeStep,
  describeTrigger,
  type EmailConfig,
  type Graph,
  graphProblems,
  type GraphProblem,
  outputsOf,
  readGraph,
  type StepConfigs,
  type WorkflowTrigger,
} from './lib/workflow-graph';
import { clockTime, describeWindow, isValidTimeZone, MIN_WINDOW_MINUTES } from './lib/workflow-schedule';
import { templateByKey, workflowTemplates, type WorkflowTemplate } from './lib/workflow-templates';
import { CampaignMailer } from './mailer.service';
import { REQUIRED_DNS } from './sending-domains.service';
import { orgFilter, resolveOrganization, scoped } from './scope';
import { CampaignsSupport } from './support.service';
import type {
  ActivateWorkflowDto,
  AddPeopleDto,
  AddPeopleResultDto,
  CreateWorkflowDto,
  PeopleQueryDto,
  SendingWindowDto,
  StepReportDto,
  StepStatsDto,
  UpdateWorkflowDto,
  UpdateWorkflowOrgSettingsDto,
  WorkflowDto,
  WorkflowGraphDto,
  WorkflowListQueryDto,
  WorkflowOrgSettingsDto,
  WorkflowPageDto,
  WorkflowPeopleDto,
  WorkflowPersonDetailDto,
  WorkflowPreviewDto,
  WorkflowReportDto,
  WorkflowSettingsDto,
} from './workflows.dto';
import { EXIT_REASONS } from './workflows.dto';
import { type FullWorkflow, LEAVE_DETAIL, liveStepRows, stepOf, windowOf, withPreheader, WorkflowEngine } from './workflows.engine';
import { WorkflowOutbox } from './workflows.outbox';

const KNOWN_TAGS = new Set(['email', 'name', 'first_name', 'unsubscribe_url', 'postal_address', 'list_name']);
const LIST_LOCKED = 'The list can only change while the workflow is off, and before anyone has been through it. Create a new workflow for the other list.';

function minutesOf(clock: string): number {
  const [h, m] = clock.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function windowColumns(input: SendingWindowDto | null): Prisma.CampaignWorkflowUncheckedUpdateInput {
  if (input === null) return { windowStart: null, windowEnd: null };
  if (!isValidTimeZone(input.timeZone)) throw validationFailed({ window: `${input.timeZone.slice(0, 64)} is not a time zone this server knows. Use a name such as Europe/London.` });
  const start = minutesOf(input.start);
  const end = minutesOf(input.end);
  if (end - start < MIN_WINDOW_MINUTES) throw validationFailed({ window: `The window must close at least ${MIN_WINDOW_MINUTES} minutes after it opens, on the same day.` });
  return { windowStart: start, windowEnd: end, windowDays: [...new Set(input.days)].sort((a, b) => a - b), timeZone: input.timeZone };
}

/** The tidy JSON of a step as stored and answered. */
function stepJson(row: CampaignWorkflowStep): Record<string, unknown> {
  const step = stepOf(row);
  const config = step.type === 'email' ? { ...(step.config as EmailConfig), design: storedDesign(row.design) } : step.config;
  return { id: step.id, type: step.type, name: step.name, config, next: step.next };
}

/** Steps from the root down, each path in output order (next, yes before no, a before b). */
function treeOrder(rootId: string | null, rows: CampaignWorkflowStep[]): CampaignWorkflowStep[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: CampaignWorkflowStep[] = [];
  const visit = (id: string | null | undefined): void => {
    const row = id ? byId.get(id) : undefined;
    if (!row || out.includes(row)) return;
    out.push(row);
    const step = stepOf(row);
    // Stored JSON keeps no key order, so the outputs are read in their own order.
    for (const key of outputsOf(step)) visit(step.next[key]);
  };
  visit(rootId);
  return [...out, ...rows.filter((r) => !out.includes(r))];
}

@Injectable()
export class WorkflowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly redis: RedisService,
    private readonly engine: WorkflowEngine,
    private readonly outbox: WorkflowOutbox,
    private readonly mailer: CampaignMailer,
    private readonly support: CampaignsSupport,
  ) {}

  // --- reading --------------------------------------------------------------------

  async find(actor: Actor, id: string): Promise<FullWorkflow> {
    const row = await this.prisma.campaignWorkflow.findFirst({ where: scoped(actor, { id }), include: { list: true, sendingDomain: true, segment: true } });
    if (!row) throw notFound('The workflow');
    return row;
  }

  private async peopleCounts(ids: string[]): Promise<Map<string, { active: number; finished: number; stopped: number }>> {
    const groups = ids.length ? await this.prisma.campaignWorkflowRun.groupBy({ by: ['workflowId', 'status'], where: { workflowId: { in: ids } }, _count: { _all: true } }) : [];
    const out = new Map<string, { active: number; finished: number; stopped: number }>();
    for (const id of ids) {
      const of = (status: string): number => groups.find((g) => g.workflowId === id && g.status === status)?._count._all ?? 0;
      out.set(id, { active: of('active'), finished: of('finished'), stopped: of('stopped') });
    }
    return out;
  }

  /** What the graph checks need to know about the organisation. */
  private async checkContext(wf: FullWorkflow, trigger: WorkflowTrigger): Promise<CheckContext> {
    const [lists, workflows, domains, campaign] = await Promise.all([
      this.prisma.campaignList.findMany({ where: { organizationId: wf.organizationId }, select: { id: true } }),
      this.prisma.campaignWorkflow.findMany({ where: { organizationId: wf.organizationId }, select: { id: true } }),
      this.prisma.domain.findMany({ where: { organizationId: wf.organizationId }, select: { name: true } }),
      trigger.campaignId ? this.prisma.campaign.findFirst({ where: { id: trigger.campaignId, organizationId: wf.organizationId }, select: { id: true } }) : null,
    ]);
    return {
      workflowId: wf.id,
      listId: wf.listId,
      hasSender: Boolean(wf.sendingDomainId && wf.fromLocalPart),
      listIds: new Set(lists.map((l) => l.id)),
      workflowIds: new Set(workflows.map((w) => w.id)),
      campaignIds: new Set(campaign ? [campaign.id] : []),
      domains: domains.map((d) => d.name.toLowerCase()),
    };
  }

  private async problemsOf(wf: FullWorkflow, trigger: WorkflowTrigger, graph: Graph): Promise<GraphProblem[]> {
    return graphProblems(trigger, graph, await this.checkContext(wf, trigger));
  }

  private async stats(wf: FullWorkflow, steps: CampaignWorkflowStep[]): Promise<Record<string, StepStatsDto>> {
    const where = { workflowId: wf.id };
    const [waiting, entered, sent, opened, clicked] = await Promise.all([
      this.prisma.campaignWorkflowRun.groupBy({ by: ['stepId'], where: { ...where, status: 'active' }, _count: { _all: true } }),
      this.prisma.campaignWorkflowVisit.groupBy({ by: ['stepId'], where, _count: { _all: true } }),
      this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId'], where: { ...where, status: 'sent' }, _count: { _all: true } }),
      wf.trackOpens ? this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId'], where: { ...where, openedAt: { not: null } }, _count: { _all: true } }) : null,
      wf.trackClicks ? this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId'], where: { ...where, clickedAt: { not: null } }, _count: { _all: true } }) : null,
    ]);
    const out: Record<string, StepStatsDto> = {};
    for (const s of steps) {
      const isEmail = s.type === 'email';
      out[s.id] = {
        waiting: waiting.find((g) => g.stepId === s.id)?._count._all ?? 0,
        entered: entered.find((g) => g.stepId === s.id)?._count._all ?? 0,
        sent: sent.find((g) => g.stepId === s.id)?._count._all ?? 0,
        opened: isEmail && opened ? (opened.find((g) => g.stepId === s.id)?._count._all ?? 0) : null,
        clicked: isEmail && clicked ? (clicked.find((g) => g.stepId === s.id)?._count._all ?? 0) : null,
      };
    }
    return out;
  }

  private async campaignName(trigger: WorkflowTrigger): Promise<string | null> {
    if (!trigger.campaignId) return null;
    return (await this.prisma.campaign.findUnique({ where: { id: trigger.campaignId }, select: { name: true } }))?.name ?? null;
  }

  private async toDto(wf: FullWorkflow): Promise<WorkflowDto> {
    const rows = treeOrder(wf.rootStepId, await liveStepRows(this.prisma, wf.id));
    const trigger = cleanTrigger(wf.trigger);
    const graph: Graph = { rootId: wf.rootStepId, steps: rows.map(stepOf) };
    const window = windowOf(wf);
    const people = (await this.peopleCounts([wf.id])).get(wf.id) ?? { active: 0, finished: 0, stopped: 0 };
    return {
      id: wf.id,
      organizationId: wf.organizationId,
      name: wf.name,
      description: wf.description,
      listId: wf.listId,
      listName: wf.list.name,
      sendingDomainId: wf.sendingDomainId,
      sendingDomain: wf.sendingDomain?.name ?? null,
      fromName: wf.fromName,
      fromLocalPart: wf.fromLocalPart,
      fromAddress: wf.sendingDomain && wf.fromLocalPart ? `${wf.fromLocalPart}@${wf.sendingDomain.name}` : null,
      replyTo: wf.replyTo,
      status: wf.status,
      pausedReason: wf.pausedReason,
      waitingReason: wf.status === 'active' ? wf.waitingReason : '',
      trigger: trigger as unknown as Record<string, unknown>,
      triggerLabel: describeTrigger(trigger, { list: wf.list.name, campaign: await this.campaignName(trigger) }),
      trackOpens: wf.trackOpens,
      trackClicks: wf.trackClicks,
      timeZone: wf.timeZone,
      window: window ? { start: clockTime(window.start), end: clockTime(window.end), days: window.days, timeZone: window.timeZone, description: describeWindow(window) } : null,
      allowReentry: wf.allowReentry,
      maxVisits: wf.maxVisits,
      segmentId: wf.segmentId,
      segmentName: wf.segment?.name ?? null,
      exitOnSegmentLeave: wf.exitOnSegmentLeave,
      frequencyCapHours: wf.frequencyCapHours,
      audience: wf.activatedAt ? (wf.enrollFrom ? 'new' : 'everyone') : null,
      rootId: wf.rootStepId,
      steps: rows.map(stepJson),
      stepCount: rows.length,
      emailCount: rows.filter((r) => r.type === 'email').length,
      version: wf.version,
      problems: await this.problemsOf(wf, trigger, graph),
      stats: await this.stats(wf, rows),
      people,
      activatedAt: wf.activatedAt,
      createdBy: wf.createdBy,
      createdAt: wf.createdAt,
      updatedAt: wf.updatedAt,
    };
  }

  async list(actor: Actor, query: WorkflowListQueryDto): Promise<WorkflowPageDto> {
    const p = paging(query);
    const where: Prisma.CampaignWorkflowWhereInput = {
      ...orgFilter(actor, query.organizationId),
      ...(query.status ? { status: query.status } : {}),
      ...(p.q ? { name: { contains: p.q, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaignWorkflow.findMany({ where, include: { list: true, sendingDomain: true }, orderBy: { createdAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.campaignWorkflow.count({ where }),
    ]);
    const ids = rows.map((r) => r.id);
    const [people, counts] = await Promise.all([
      this.peopleCounts(ids),
      ids.length ? this.prisma.campaignWorkflowStep.groupBy({ by: ['workflowId', 'type'], where: { workflowId: { in: ids }, deletedAt: null }, _count: { _all: true } }) : [],
    ]);
    const items = await Promise.all(
      rows.map(async (r) => {
        const trigger = cleanTrigger(r.trigger);
        const mine = counts.filter((g) => g.workflowId === r.id);
        return {
          id: r.id,
          organizationId: r.organizationId,
          name: r.name,
          listId: r.listId,
          listName: r.list.name,
          sendingDomainId: r.sendingDomainId,
          sendingDomain: r.sendingDomain?.name ?? null,
          status: r.status,
          pausedReason: r.pausedReason,
          trigger: trigger as unknown as Record<string, unknown>,
          triggerLabel: describeTrigger(trigger, { list: r.list.name, campaign: await this.campaignName(trigger) }),
          stepCount: mine.reduce((sum, g) => sum + g._count._all, 0),
          emailCount: mine.find((g) => g.type === 'email')?._count._all ?? 0,
          people: people.get(r.id) ?? { active: 0, finished: 0, stopped: 0 },
          activatedAt: r.activatedAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        };
      }),
    );
    return pageOf(items, total, p);
  }

  async get(actor: Actor, id: string): Promise<WorkflowDto> {
    return this.toDto(await this.find(actor, id));
  }

  templates(): WorkflowTemplate[] {
    return workflowTemplates();
  }

  // --- settings -------------------------------------------------------------------

  private checkReplyTo(value: string | undefined): string | undefined {
    if (value === undefined || value.trim() === '') return value === undefined ? undefined : '';
    const email = normalizeEmail(value);
    if (!email) throw validationFailed({ replyTo: 'Enter a valid email address for replies, or leave it empty.' });
    return email;
  }

  /** The settings columns from the API, checked against the workflow's organisation and list. */
  private async settingsData(organizationId: string, listId: string, dto: WorkflowSettingsDto): Promise<Prisma.CampaignWorkflowUncheckedUpdateInput> {
    if (dto.sendingDomainId) {
      const domain = await this.prisma.campaignSendingDomain.findFirst({ where: { id: dto.sendingDomainId, organizationId }, select: { id: true } });
      if (!domain) throw validationFailed({ sendingDomainId: 'Choose a sending domain of the same organisation as the list.' });
    }
    if (dto.segmentId) {
      const segment = await this.prisma.campaignSegment.findFirst({ where: { id: dto.segmentId, listId }, select: { id: true } });
      if (!segment) throw validationFailed({ segmentId: 'Choose a segment of the workflow’s list.' });
    }
    if (dto.timeZone !== undefined && !isValidTimeZone(dto.timeZone)) throw validationFailed({ timeZone: `${dto.timeZone.slice(0, 64)} is not a time zone this server knows. Use a name such as Europe/London.` });
    const replyTo = this.checkReplyTo(dto.replyTo);
    return {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
      ...(dto.sendingDomainId !== undefined ? { sendingDomainId: dto.sendingDomainId } : {}),
      ...(dto.fromName !== undefined ? { fromName: dto.fromName.trim() } : {}),
      ...(dto.fromLocalPart !== undefined ? { fromLocalPart: dto.fromLocalPart } : {}),
      ...(replyTo !== undefined ? { replyTo } : {}),
      ...(dto.trackOpens !== undefined ? { trackOpens: dto.trackOpens } : {}),
      ...(dto.trackClicks !== undefined ? { trackClicks: dto.trackClicks } : {}),
      ...(dto.timeZone !== undefined ? { timeZone: dto.timeZone } : {}),
      ...(dto.allowReentry !== undefined ? { allowReentry: dto.allowReentry } : {}),
      ...(dto.maxVisits !== undefined ? { maxVisits: dto.maxVisits } : {}),
      ...(dto.segmentId !== undefined ? { segmentId: dto.segmentId } : {}),
      ...(dto.exitOnSegmentLeave !== undefined ? { exitOnSegmentLeave: dto.exitOnSegmentLeave } : {}),
      ...(dto.frequencyCapHours !== undefined ? { frequencyCapHours: dto.frequencyCapHours } : {}),
      ...(dto.window !== undefined ? windowColumns(dto.window) : {}),
    };
  }

  async create(actor: Actor, dto: CreateWorkflowDto, ctx: RequestContext): Promise<WorkflowDto> {
    if (!dto.name?.trim()) throw validationFailed({ name: 'Give the workflow a name.' });
    const list = await this.prisma.campaignList.findFirst({ where: scoped(actor, { id: dto.listId }) });
    if (!list) throw validationFailed({ listId: 'Choose one of your lists.' });
    if (dto.organizationId && dto.organizationId !== list.organizationId) throw validationFailed({ listId: 'This list belongs to another organisation.' });
    const settings = await this.settingsData(list.organizationId, list.id, dto);
    const template = templateByKey(dto.template);
    const trigger = dto.trigger ? cleanTrigger(dto.trigger) : template.trigger;
    const id = await this.prisma.$transaction(async (tx) => {
      const created = await tx.campaignWorkflow.create({
        data: {
          fromName: list.fromName,
          ...(settings as Prisma.CampaignWorkflowUncheckedCreateInput),
          organizationId: list.organizationId,
          listId: list.id,
          name: dto.name?.trim() ?? '',
          triggerType: trigger.type,
          trigger: trigger as unknown as Prisma.InputJsonValue,
          rootStepId: template.rootId,
          createdBy: actor.email,
        },
      });
      for (const step of template.steps) {
        await tx.campaignWorkflowStep.create({
          data: { id: step.id, workflowId: created.id, type: step.type, name: step.name, config: step.config as unknown as Prisma.InputJsonValue, next: step.next },
        });
      }
      await this.audit.record(
        { action: 'campaigns.workflow.create', actor, targetType: 'campaign_workflow', targetId: created.id, target: created.name, organizationId: created.organizationId, details: { template: template.key } },
        ctx,
        tx,
      );
      await this.events.emit('campaign_workflow.created', { id: created.id, name: created.name }, { organizationId: created.organizationId }, tx);
      return created.id;
    });
    return this.get(actor, id);
  }

  async update(actor: Actor, id: string, dto: UpdateWorkflowDto, ctx: RequestContext): Promise<WorkflowDto> {
    const wf = await this.find(actor, id);
    let listId = wf.listId;
    if (dto.listId !== undefined && dto.listId !== wf.listId) {
      if (wf.status !== 'draft' || (await this.prisma.campaignWorkflowRun.count({ where: { workflowId: wf.id } })) > 0) throw conflict('workflow_list_locked', LIST_LOCKED);
      const list = await this.prisma.campaignList.findFirst({ where: { id: dto.listId, organizationId: wf.organizationId } });
      if (!list) throw validationFailed({ listId: 'Choose a list of the workflow’s organisation.' });
      listId = list.id;
    }
    const data = await this.settingsData(wf.organizationId, listId, dto);
    const segmentGone = listId !== wf.listId && dto.segmentId === undefined ? { segmentId: null } : {};
    await this.prisma.campaignWorkflow.update({ where: { id: wf.id }, data: { ...data, ...segmentGone, listId } });
    await this.audit.record({ action: 'campaigns.workflow.update', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId, details: { ...dto } }, ctx);
    if (wf.status === 'active') await this.engine.enqueue(wf.id);
    return this.get(actor, id);
  }

  /**
   * Saves the trigger and every step at once. People at a step that was
   * removed move on to what followed it (keeping the time they already
   * waited), or finish when nothing did; email of removed steps not sent
   * yet is left out. People at a changed wait are looked at again at once.
   */
  async saveGraph(actor: Actor, id: string, dto: WorkflowGraphDto, ctx: RequestContext): Promise<WorkflowDto> {
    const wf = await this.find(actor, id);
    if (dto.version !== wf.version) {
      throw conflict('workflow_changed', 'Someone saved this workflow after you opened it. Reload it to see their changes, then make yours again.');
    }
    const read = readGraph(dto.rootId, dto.steps);
    if (!read.ok) throw badRequest('invalid_graph', read.message, { steps: read.message });
    const graph = read.graph;
    const trigger = cleanTrigger(dto.trigger);
    const oldRows = await liveStepRows(this.prisma, wf.id);
    const oldById = new Map(oldRows.map((r) => [r.id, r]));
    const deletedElsewhere = await this.prisma.campaignWorkflowStep.findMany({ where: { id: { in: graph.steps.map((s) => s.id) }, NOT: { workflowId: wf.id, deletedAt: null } }, select: { id: true } });
    if (deletedElsewhere.length > 0) throw validationFailed({ steps: 'A step id is already used. Give new steps new ids.' });

    // Internal webhook addresses are for organisation administrators only.
    const admin = actor.isOwner || actor.orgIds.includes(wf.organizationId);
    for (const step of graph.steps) {
      if (step.type !== 'webhook') continue;
      const config = step.config as StepConfigs['webhook'];
      const before = oldById.get(step.id);
      const old = before?.type === 'webhook' ? (stepOf(before).config as StepConfigs['webhook']) : null;
      const unchanged = old?.allowInternal && old.url === config.url;
      if (config.allowInternal && !unchanged && !admin) {
        throw forbidden('Only an organisation administrator can let a webhook step reach internal addresses, or change the address of one that does.', 'internal_webhook_admin_only');
      }
    }

    // Email designs are rendered here, never taken from the browser.
    const designs = new Map<string, ReturnType<typeof designUpdate>>();
    for (const raw of dto.steps) {
      const config = raw.config && typeof raw.config === 'object' ? (raw.config as Record<string, unknown>) : {};
      if (raw.type === 'email' && typeof raw.id === 'string') designs.set(raw.id.toLowerCase(), designUpdate(config.design ?? null));
    }
    for (const step of graph.steps) {
      const html = designs.get(step.id)?.html;
      if (step.type === 'email' && html !== undefined) (step.config as EmailConfig).html = html;
    }

    const problems = await this.problemsOf(wf, trigger, graph);
    if (wf.status !== 'draft' && problems.length > 0) {
      throw unprocessable('workflow_has_problems', `This workflow is on, so it can only be saved without problems. ${problems.map((p) => p.message).join(' ')}`);
    }

    const now = new Date();
    const newIds = new Set(graph.steps.map((s) => s.id));
    const removed = oldRows.filter((r) => !newIds.has(r.id));
    // Where people at a removed step go: the first step after it (in the old tree) that is still there.
    const oldSteps = new Map(oldRows.map((r) => [r.id, stepOf(r)]));
    const successor = (stepId: string): string | null => {
      let current = oldSteps.get(stepId);
      const seen = new Set<string>();
      while (current && !seen.has(current.id)) {
        seen.add(current.id);
        const nextId = current.next.next ?? Object.values(current.next).find((v) => v) ?? null;
        if (!nextId) return null;
        if (newIds.has(nextId)) return nextId;
        current = oldSteps.get(nextId);
      }
      return null;
    };
    const changedWaits = graph.steps.filter((s) => {
      const before = oldById.get(s.id);
      return before && (before.type !== s.type || (s.type === 'wait' && JSON.stringify(stepOf(before).config) !== JSON.stringify(s.config)));
    });
    const triggerChanged = JSON.stringify(cleanTrigger(wf.trigger)) !== JSON.stringify(trigger);

    await this.prisma.$transaction(
      async (tx) => {
        const bumped = await tx.campaignWorkflow.updateMany({
          where: { id: wf.id, version: wf.version },
          data: {
            version: { increment: 1 },
            rootStepId: graph.rootId,
            triggerType: trigger.type,
            trigger: trigger as unknown as Prisma.InputJsonValue,
            // A new trigger starts looking from now, so old clicks or events do not start people.
            ...(triggerChanged ? { triggerCheckedAt: null, triggerCheckedDay: '', ...(wf.activatedAt && wf.enrollFrom ? { enrollFrom: now } : {}) } : {}),
          },
        });
        if (bumped.count === 0) throw conflict('workflow_changed', 'Someone saved this workflow after you opened it. Reload it to see their changes, then make yours again.');
        for (const step of graph.steps) {
          const design = designs.get(step.id)?.design;
          const data = {
            type: step.type,
            name: step.name,
            config: step.config as unknown as Prisma.InputJsonValue,
            next: step.next,
            ...(step.type === 'email' ? (design !== undefined ? { design } : {}) : { design: Prisma.DbNull }),
          };
          if (oldById.has(step.id)) await tx.campaignWorkflowStep.update({ where: { id: step.id }, data });
          else await tx.campaignWorkflowStep.create({ data: { id: step.id, workflowId: wf.id, ...data } });
        }
        for (const row of removed) {
          await tx.campaignWorkflowStep.update({ where: { id: row.id }, data: { deletedAt: now } });
          await tx.campaignWorkflowMessage.updateMany({ where: { stepId: row.id, status: 'queued' }, data: { status: 'skipped', detail: 'Left out: the step was deleted before this message went.' } });
          const to = successor(row.id);
          if (to) {
            await tx.campaignWorkflowRun.updateMany({ where: { workflowId: wf.id, stepId: row.id, status: 'active' }, data: { jumpTo: to, jumpReason: 'edited', dueAt: now } });
          } else {
            const ids = (await tx.campaignWorkflowRun.findMany({ where: { workflowId: wf.id, stepId: row.id, status: 'active' }, select: { id: true } })).map((r) => r.id);
            await this.engine.closeVisits(tx, ids, now, 'The step was deleted');
            await tx.campaignWorkflowRun.updateMany({ where: { id: { in: ids } }, data: { status: 'finished', stopReason: 'ended', stepId: null, dueAt: null, endedAt: now } });
          }
        }
        // Jumps to steps that are gone are cleared.
        await tx.campaignWorkflowRun.updateMany({ where: { workflowId: wf.id, status: 'active', jumpTo: { in: removed.map((r) => r.id) } }, data: { jumpTo: null, dueAt: now } });
        for (const step of changedWaits) {
          await tx.campaignWorkflowRun.updateMany({ where: { workflowId: wf.id, stepId: step.id, status: 'active', dueAt: { not: null } }, data: { dueAt: now } });
        }
        await this.audit.record(
          {
            action: 'campaigns.workflow.save',
            actor,
            targetType: 'campaign_workflow',
            targetId: wf.id,
            target: wf.name,
            organizationId: wf.organizationId,
            details: { version: wf.version + 1, steps: graph.steps.length, removed: removed.map((r) => r.id), trigger: trigger.type },
          },
          ctx,
          tx,
        );
      },
      { timeout: 60_000 },
    );
    if (wf.status === 'active') await this.engine.enqueue(wf.id);
    return this.get(actor, id);
  }

  async duplicate(actor: Actor, id: string, ctx: RequestContext): Promise<WorkflowDto> {
    const wf = await this.find(actor, id);
    const rows = await liveStepRows(this.prisma, wf.id);
    const ids = new Map(rows.map((r) => [r.id, randomUUID()]));
    const remap = (value: unknown): unknown => (typeof value === 'string' && ids.has(value) ? ids.get(value) : value);
    const copyId = await this.prisma.$transaction(async (tx) => {
      const copy = await tx.campaignWorkflow.create({
        data: {
          organizationId: wf.organizationId,
          listId: wf.listId,
          sendingDomainId: wf.sendingDomainId,
          name: `${wf.name} (copy)`.slice(0, 100),
          description: wf.description,
          fromName: wf.fromName,
          fromLocalPart: wf.fromLocalPart,
          replyTo: wf.replyTo,
          triggerType: wf.triggerType,
          trigger: wf.trigger as Prisma.InputJsonValue,
          rootStepId: wf.rootStepId ? (ids.get(wf.rootStepId) ?? null) : null,
          allowReentry: wf.allowReentry,
          maxVisits: wf.maxVisits,
          segmentId: wf.segmentId,
          exitOnSegmentLeave: wf.exitOnSegmentLeave,
          frequencyCapHours: wf.frequencyCapHours,
          trackOpens: wf.trackOpens,
          trackClicks: wf.trackClicks,
          windowStart: wf.windowStart,
          windowEnd: wf.windowEnd,
          windowDays: wf.windowDays,
          timeZone: wf.timeZone,
          createdBy: actor.email,
        },
      });
      for (const row of rows) {
        const step = stepOf(row);
        const config = Object.fromEntries(Object.entries(step.config as Record<string, unknown>).map(([k, v]) => [k, k === 'stepId' ? remap(v) : v]));
        if (Array.isArray((config as { conditions?: unknown }).conditions)) {
          (config as { conditions: Array<Record<string, unknown>> }).conditions = (config as { conditions: Array<Record<string, unknown>> }).conditions.map((c) => ({ ...c, ...(c.stepId ? { stepId: remap(c.stepId) } : {}) }));
        }
        await tx.campaignWorkflowStep.create({
          data: {
            id: ids.get(row.id) as string,
            workflowId: copy.id,
            type: row.type,
            name: row.name,
            config: config as Prisma.InputJsonValue,
            design: row.design === null ? Prisma.DbNull : (row.design as Prisma.InputJsonValue),
            next: Object.fromEntries(Object.entries(step.next).map(([k, v]) => [k, v ? (ids.get(v) ?? null) : null])),
          },
        });
      }
      await this.audit.record({ action: 'campaigns.workflow.create', actor, targetType: 'campaign_workflow', targetId: copy.id, target: copy.name, organizationId: copy.organizationId, details: { copyOf: wf.id } }, ctx, tx);
      return copy.id;
    });
    return this.get(actor, copyId);
  }

  async remove(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const wf = await this.find(actor, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.campaignWorkflow.delete({ where: { id: wf.id } });
      await this.audit.record({ action: 'campaigns.workflow.delete', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId }, ctx, tx);
      await this.events.emit('campaign_workflow.deleted', { id: wf.id, name: wf.name }, { organizationId: wf.organizationId }, tx);
    });
  }

  // --- on, off, paused ------------------------------------------------------------

  /** Problems that stop a workflow from running, in plain words. */
  private async preflight(wf: FullWorkflow): Promise<void> {
    const rows = await liveStepRows(this.prisma, wf.id);
    const trigger = cleanTrigger(wf.trigger);
    const problems = (await this.problemsOf(wf, trigger, { rootId: wf.rootStepId, steps: rows.map(stepOf) })).map((p) => p.message);
    if (rows.some((r) => r.type === 'email')) {
      if (!wf.list.postalAddress.trim()) problems.push(`Add a postal address to the list "${wf.list.name}". It appears in every email, as anti-spam laws require.`);
      const domain = wf.sendingDomain;
      if (domain) {
        const records = Array.isArray(domain.dnsRecords) ? (domain.dnsRecords as unknown as DnsRecordResult[]) : [];
        const failing = REQUIRED_DNS.filter((type) => records.find((r) => r.type === type)?.status !== 'ok');
        if (!domain.verifiedAt || failing.length > 0) {
          problems.push(`${domain.name} is not ready to send: check its DNS records (${(failing.length ? failing : REQUIRED_DNS).join(', ')}) on the sending domain's page.`);
        } else if (!(await sendingAllowed(this.prisma, domain.id))) {
          problems.push(`${domain.name} cannot send while its domain or organisation is suspended, or while its domain is not verified.`);
        }
      }
    }
    if (problems.length > 0) throw unprocessable('workflow_not_ready', [...new Set(problems)].join(' '));
  }

  async activate(actor: Actor, id: string, dto: ActivateWorkflowDto, ctx: RequestContext): Promise<WorkflowDto> {
    const wf = await this.find(actor, id);
    if (wf.status === 'active') throw conflict('workflow_active', 'This workflow is already on.');
    if (wf.status === 'paused') throw conflict('workflow_paused', 'This workflow is paused. Resume it instead.');
    await this.preflight(wf);
    const trigger = cleanTrigger(wf.trigger);
    // "Everyone" only means something for list and tag triggers; others start from now.
    const everyone = dto.audience === 'everyone' && (trigger.type === 'list_join' || trigger.type === 'tag_added');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const done = await tx.campaignWorkflow.updateMany({
        where: { id: wf.id, status: 'draft' },
        data: { status: 'active', activatedAt: now, enrollFrom: everyone ? null : now, triggerCheckedAt: null, triggerCheckedDay: '', peopleCheckedAt: null, pausedReason: '', waitingReason: '' },
      });
      if (done.count === 0) throw conflict('workflow_active', 'This workflow is already on.');
      if (everyone) {
        // People stopped when it was turned off carry on where they were; their wait starts again now.
        const back = await tx.campaignWorkflowRun.findMany({ where: { workflowId: wf.id, status: 'stopped', stopReason: 'turned_off' }, select: { id: true } });
        await tx.campaignWorkflowRun.updateMany({ where: { id: { in: back.map((r) => r.id) } }, data: { status: 'active', stopReason: '', endedAt: null, arrivedAt: now, dueAt: now } });
        await tx.$executeRaw`
          UPDATE campaign_workflow_visits v SET left_at = NULL, outcome = '', detail = ''
          FROM campaign_workflow_runs r
          WHERE r.id = ANY(${back.map((r) => r.id)}::uuid[]) AND v.run_id = r.id AND v.step_id = r.step_id AND v.round = r.round AND v.visit = r.visit`;
      }
      await this.audit.record(
        { action: 'campaigns.workflow.activate', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId, details: { audience: everyone ? 'everyone' : 'new' } },
        ctx,
        tx,
      );
      await this.events.emit('campaign_workflow.activated', { id: wf.id, name: wf.name, audience: everyone ? 'everyone' : 'new' }, { organizationId: wf.organizationId }, tx);
    });
    await this.engine.enqueue(wf.id);
    return this.get(actor, id);
  }

  async pause(actor: Actor, id: string, ctx: RequestContext): Promise<WorkflowDto> {
    const wf = await this.find(actor, id);
    const done = await this.prisma.campaignWorkflow.updateMany({ where: { id: wf.id, status: 'active' }, data: { status: 'paused', pausedReason: `Paused by ${actor.email}.`, waitingReason: '' } });
    if (done.count === 0) throw conflict('workflow_not_active', 'Only a workflow that is on can be paused.');
    await this.audit.record({ action: 'campaigns.workflow.pause', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId }, ctx);
    await this.events.emitQuietly('campaign_workflow.paused', { id: wf.id, name: wf.name, automatic: false }, { organizationId: wf.organizationId });
    return this.get(actor, id);
  }

  async resume(actor: Actor, id: string, ctx: RequestContext): Promise<WorkflowDto> {
    const wf = await this.find(actor, id);
    if (wf.status !== 'paused') throw conflict('workflow_not_paused', 'Only a paused workflow can be resumed.');
    await this.preflight(wf);
    const done = await this.prisma.campaignWorkflow.updateMany({ where: { id: wf.id, status: 'paused' }, data: { status: 'active', pausedReason: '', peopleCheckedAt: null } });
    if (done.count === 0) throw conflict('workflow_not_paused', 'Only a paused workflow can be resumed.');
    await this.audit.record(
      { action: 'campaigns.workflow.resume', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId, details: { pausedReason: wf.pausedReason } },
      ctx,
    );
    await this.events.emitQuietly('campaign_workflow.resumed', { id: wf.id, name: wf.name }, { organizationId: wf.organizationId });
    await this.engine.enqueue(wf.id);
    return this.get(actor, id);
  }

  /** Turns a workflow off: everyone in it stops, and email not sent yet is not sent. */
  async deactivate(actor: Actor, id: string, ctx: RequestContext): Promise<WorkflowDto> {
    const wf = await this.find(actor, id);
    const now = new Date();
    await this.prisma.$transaction(
      async (tx) => {
        const done = await tx.campaignWorkflow.updateMany({ where: { id: wf.id, status: { in: ['active', 'paused'] } }, data: { status: 'draft', waitingReason: '' } });
        if (done.count === 0) throw conflict('workflow_not_active', 'This workflow is already off.');
        const ids = (await tx.campaignWorkflowRun.findMany({ where: { workflowId: wf.id, status: 'active' }, select: { id: true } })).map((r) => r.id);
        await this.engine.closeVisits(tx, ids, now, LEAVE_DETAIL.turned_off as string);
        await tx.campaignWorkflowRun.updateMany({ where: { id: { in: ids } }, data: { status: 'stopped', stopReason: 'turned_off', endedAt: now, dueAt: null, jumpTo: null } });
        await tx.campaignWorkflowMessage.updateMany({ where: { workflowId: wf.id, status: 'queued' }, data: { status: 'skipped', detail: 'Left out: the workflow was turned off before this message went.' } });
        await this.audit.record({ action: 'campaigns.workflow.deactivate', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId }, ctx, tx);
        await this.events.emit('campaign_workflow.turned_off', { id: wf.id, name: wf.name }, { organizationId: wf.organizationId }, tx);
      },
      { timeout: 60_000 },
    );
    return this.get(actor, id);
  }

  // --- preview and test -------------------------------------------------------------

  private async emailStep(wf: FullWorkflow, stepId: string): Promise<EmailConfig> {
    const row = await this.prisma.campaignWorkflowStep.findFirst({ where: { id: stepId, workflowId: wf.id, deletedAt: null } });
    if (!row || row.type !== 'email') throw notFound('The email step');
    return stepOf(row).config as EmailConfig;
  }

  async preview(actor: Actor, id: string, stepId: string, dto: PreviewCampaignDto): Promise<WorkflowPreviewDto> {
    const wf = await this.find(actor, id);
    const email = await this.emailStep(wf, stepId);
    const subscriber = dto.subscriberId
      ? await this.prisma.campaignSubscriber.findFirst({ where: { id: dto.subscriberId, listId: wf.listId } })
      : await this.prisma.campaignSubscriber.findFirst({ where: { listId: wf.listId, status: 'subscribed' }, orderBy: { createdAt: 'asc' } });
    if (dto.subscriberId && !subscriber) throw validationFailed({ subscriberId: 'This person is not on the workflow’s list.' });
    const content = renderFor(
      { subject: email.subject, html: withPreheader(email.html, email.preheader), text: email.text },
      {
        email: subscriber?.email ?? `someone@${wf.sendingDomain?.name ?? 'example.com'}`,
        name: subscriber?.name ?? 'Alex Example',
        fields: (subscriber?.fields ?? {}) as Record<string, unknown>,
        unsubscribeUrl: this.support.publicLink('unsubscribe/test'),
        postalAddress: wf.list.postalAddress,
        listName: wf.list.name,
      },
    );
    const seen = new Set<string>();
    const sample = await this.prisma.campaignSubscriber.findMany({ where: { listId: wf.listId }, select: { fields: true }, take: 200 });
    for (const s of sample) for (const key of Object.keys((s.fields ?? {}) as object)) seen.add(key.toLowerCase());
    const unknownTags = [...new Set([...mergeTags(email.subject), ...mergeTags(email.preheader), ...mergeTags(email.html), ...mergeTags(email.text)])].filter(
      (tag) => !KNOWN_TAGS.has(tag) && !tag.startsWith('event.') && !seen.has(tag.replace(/^fields\./, '')),
    );
    return { ...content, unknownTags };
  }

  async testSend(actor: Actor, id: string, stepId: string, dto: TestSendDto, ctx: RequestContext): Promise<TestSendResultDto> {
    const wf = await this.find(actor, id);
    const email = await this.emailStep(wf, stepId);
    const domain = wf.sendingDomain;
    if (!domain || !wf.fromLocalPart) throw unprocessable('no_sender', 'Choose a sending domain and a from address in the settings first.');
    if (!domain.verifiedAt || !(await sendingAllowed(this.prisma, domain.id))) {
      throw unprocessable('domain_not_ready', `${domain.name} cannot send yet: it must be verified, and its domain and organisation must not be suspended.`);
    }
    const addresses = dto.to.map((to) => ({ raw: to, email: normalizeEmail(to) }));
    const invalid = addresses.find((a) => !a.email);
    if (invalid) throw validationFailed({ to: `${invalid.raw.slice(0, 100)} is not a valid email address.` });
    const hits = await this.redis.hit(`campaigns:workflow-test:${wf.id}`, 3600);
    if (hits.count > 20) throw tooManyRequests('Test messages for this workflow are limited to 20 an hour. Try again later.', hits.ttl);
    const result: TestSendResultDto = { sent: [], failed: [] };
    for (const { email: to } of addresses) {
      const address = to as string;
      const content = renderFor(
        { subject: email.subject || '(no subject)', html: withPreheader(email.html, email.preheader), text: email.text },
        { email: address, name: '', fields: {}, unsubscribeUrl: this.support.publicLink('unsubscribe/test'), postalAddress: wf.list.postalAddress, listName: wf.list.name },
      );
      try {
        await this.mailer.sendSingle(
          {
            from: { name: wf.fromName, address: `${wf.fromLocalPart}@${domain.name}` },
            to: address,
            replyTo: wf.replyTo || undefined,
            subject: `[Test] ${content.subject}`,
            html: content.html,
            text: content.text,
            messageId: this.mailer.messageId(randomUUID(), domain.name),
            headers: [['X-Rexo-Test', 'yes']],
          },
          this.mailer.systemBounceAddress(domain.name),
        );
        result.sent.push(address);
      } catch (err) {
        result.failed.push({ to: address, message: err instanceof SmtpError ? `The mail server did not accept it: ${err.message}` : 'The mail server could not be reached.' });
      }
    }
    await this.audit.record(
      { action: 'campaigns.workflow.test_send', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId, details: { stepId, to: result.sent } },
      ctx,
    );
    return result;
  }

  // --- reports and people ------------------------------------------------------------

  async report(actor: Actor, id: string): Promise<WorkflowReportDto> {
    const wf = await this.find(actor, id);
    const where = { workflowId: wf.id };
    const [rows, byStatus, byDelivery, complained, unsubscribed, opens, clicks, byPeople, exited, waiting, entered, paths, actions] = await Promise.all([
      this.prisma.campaignWorkflowStep.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId', 'status'], where, _count: { _all: true } }),
      this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId', 'delivery'], where, _count: { _all: true } }),
      this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId'], where: { ...where, complainedAt: { not: null } }, _count: { _all: true } }),
      this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId'], where: { ...where, unsubscribedAt: { not: null } }, _count: { _all: true } }),
      wf.trackOpens ? this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId'], where: { ...where, openCount: { gt: 0 } }, _count: { _all: true }, _sum: { openCount: true } }) : null,
      wf.trackClicks ? this.prisma.campaignWorkflowMessage.groupBy({ by: ['stepId'], where: { ...where, clickCount: { gt: 0 } }, _count: { _all: true }, _sum: { clickCount: true } }) : null,
      this.prisma.campaignWorkflowRun.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.campaignWorkflowRun.groupBy({ by: ['stopReason'], where: { ...where, status: { not: 'active' } }, _count: { _all: true } }),
      this.prisma.campaignWorkflowRun.groupBy({ by: ['stepId'], where: { ...where, status: 'active' }, _count: { _all: true } }),
      this.prisma.campaignWorkflowVisit.groupBy({ by: ['stepId'], where, _count: { _all: true } }),
      this.prisma.campaignWorkflowVisit.groupBy({ by: ['stepId', 'outcome'], where: { ...where, leftAt: { not: null } }, _count: { _all: true } }),
      this.prisma.campaignWorkflowAction.groupBy({ by: ['stepId', 'status'], where, _count: { _all: true } }),
    ]);
    const links = wf.trackClicks ? await this.prisma.campaignWorkflowLink.findMany({ where: { stepId: { in: rows.map((s) => s.id) } }, orderBy: { clicks: 'desc' } }) : [];
    const of = (groups: Array<{ stepId: string | null; _count: { _all: number } }>, stepId: string): number => groups.find((g) => g.stepId === stepId)?._count._all ?? 0;
    const status = (stepId: string, s: string): number => byStatus.find((g) => g.stepId === stepId && g.status === s)?._count._all ?? 0;
    const delivery = (stepId: string, d: string): number => byDelivery.find((g) => g.stepId === stepId && g.delivery === d)?._count._all ?? 0;
    const people = (s: string): number => byPeople.find((g) => g.status === s)?._count._all ?? 0;
    const exitedBy = Object.fromEntries(EXIT_REASONS.map((r) => [r, exited.find((g) => g.stopReason === r)?._count._all ?? 0]));
    const steps: StepReportDto[] = rows
      // A deleted step stays in the report only when someone went through it.
      .filter((s) => !s.deletedAt || entered.some((g) => g.stepId === s.id) || byStatus.some((g) => g.stepId === s.id))
      .sort((a, b) => Number(Boolean(a.deletedAt)) - Number(Boolean(b.deletedAt)))
      .map((row) => {
        const step = stepOf(row);
        const opened = opens?.find((g) => g.stepId === row.id);
        const clicked = clicks?.find((g) => g.stepId === row.id);
        const mineActions = actions.filter((g) => g.stepId === row.id);
        return {
          stepId: row.id,
          type: row.type,
          name: row.name,
          label: describeStep(step),
          deleted: Boolean(row.deletedAt),
          waiting: row.deletedAt ? 0 : of(waiting, row.id),
          entered: of(entered, row.id),
          paths: Object.fromEntries(paths.filter((g) => g.stepId === row.id).map((g) => [g.outcome, g._count._all])),
          email:
            row.type === 'email'
              ? {
                  queued: status(row.id, 'queued') + status(row.id, 'sending'),
                  sent: status(row.id, 'sent'),
                  failed: status(row.id, 'failed'),
                  skipped: status(row.id, 'skipped'),
                  delivered: delivery(row.id, 'delivered'),
                  deferred: delivery(row.id, 'deferred'),
                  bounced: delivery(row.id, 'bounced'),
                  complained: of(complained, row.id),
                  unsubscribed: of(unsubscribed, row.id),
                  opens: opens ? { unique: opened?._count._all ?? 0, total: opened?._sum.openCount ?? 0, estimate: true } : null,
                  clicks: clicks
                    ? { unique: clicked?._count._all ?? 0, total: clicked?._sum.clickCount ?? 0, links: links.filter((l) => l.stepId === row.id).slice(0, 50).map((l) => ({ url: l.url, clicks: l.clicks })) }
                    : null,
                }
              : null,
          actions: row.type === 'webhook' || row.type === 'notify' ? Object.fromEntries(mineActions.map((g) => [g.status, g._count._all])) : null,
        };
      });
    return { workflowId: wf.id, status: wf.status, people: { active: people('active'), finished: people('finished'), stopped: people('stopped'), exitedBy }, steps };
  }

  async people(actor: Actor, id: string, query: PeopleQueryDto): Promise<WorkflowPeopleDto> {
    const wf = await this.find(actor, id);
    const p = paging(query);
    const where: Prisma.CampaignWorkflowRunWhereInput = {
      workflowId: wf.id,
      ...(query.status ? { status: query.status } : {}),
      ...(p.q ? { email: { contains: p.q.toLowerCase() } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaignWorkflowRun.findMany({ where, orderBy: [{ enrolledAt: 'desc' }, { id: 'asc' }], skip: p.skip, take: p.take }),
      this.prisma.campaignWorkflowRun.count({ where }),
    ]);
    const visits = rows.length ? await this.prisma.campaignWorkflowVisit.groupBy({ by: ['runId', 'round'], where: { runId: { in: rows.map((r) => r.id) } }, _count: { _all: true } }) : [];
    return pageOf(
      rows.map((r) => ({
        id: r.id,
        subscriberId: r.subscriberId,
        email: r.email,
        status: r.status,
        exitReason: r.stopReason,
        round: r.round,
        stepId: r.status === 'active' ? r.stepId : null,
        dueAt: r.status === 'active' ? r.dueAt : null,
        enteredAt: r.enrolledAt,
        endedAt: r.endedAt,
        visits: visits.find((g) => g.runId === r.id && g.round === r.round)?._count._all ?? 0,
      })),
      total,
      p,
    );
  }

  async person(actor: Actor, id: string, runId: string): Promise<WorkflowPersonDetailDto> {
    const wf = await this.find(actor, id);
    const run = await this.prisma.campaignWorkflowRun.findFirst({ where: { id: runId, workflowId: wf.id } });
    if (!run) throw notFound('The person');
    const visits = await this.prisma.campaignWorkflowVisit.findMany({ where: { runId: run.id }, orderBy: [{ enteredAt: 'asc' }, { round: 'asc' }], include: { step: true }, take: 500 });
    return {
      id: run.id,
      subscriberId: run.subscriberId,
      email: run.email,
      status: run.status,
      exitReason: run.stopReason,
      round: run.round,
      stepId: run.status === 'active' ? run.stepId : null,
      dueAt: run.status === 'active' ? run.dueAt : null,
      enteredAt: run.enrolledAt,
      endedAt: run.endedAt,
      visits: visits.filter((v) => v.round === run.round).length,
      context: run.context && typeof run.context === 'object' && !Array.isArray(run.context) ? run.context : {},
      activity: visits.map((v) => ({
        stepId: v.stepId,
        stepType: v.step.type,
        stepLabel: v.step.deletedAt ? `${describeStep(stepOf(v.step))} (step deleted)` : describeStep(stepOf(v.step)),
        round: v.round,
        enteredAt: v.enteredAt,
        leftAt: v.leftAt,
        outcome: v.outcome,
        detail: v.detail,
      })),
    };
  }

  async addPeople(actor: Actor, id: string, dto: AddPeopleDto, ctx: RequestContext): Promise<AddPeopleResultDto> {
    const wf = await this.find(actor, id);
    if (wf.status === 'draft') throw conflict('workflow_not_active', 'Turn the workflow on before adding people to it.');
    let ids = [...new Set(dto.subscriberIds ?? [])];
    if (dto.segmentId) {
      const segment = await this.prisma.campaignSegment.findFirst({ where: { id: dto.segmentId, listId: wf.listId } });
      if (!segment) throw validationFailed({ segmentId: 'Choose a segment of the workflow’s list.' });
      const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT s.id FROM campaign_subscribers s WHERE ${eligibleWhere(wf.listId, false, storedRule(segment.match, segment.conditions), new Date())} LIMIT 50000`;
      ids = [...new Set([...ids, ...rows.map((r) => r.id)])];
    }
    if (ids.length === 0) throw validationFailed({ subscriberIds: 'Choose the people to add.' });
    const now = new Date();
    const added = await this.engine.startPeople(wf, ids, now);
    await this.audit.record(
      { action: 'campaigns.workflow.add_people', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId, details: { added, asked: ids.length, segmentId: dto.segmentId ?? null } },
      ctx,
    );
    if (wf.status === 'active') await this.engine.enqueue(wf.id);
    return { added, skipped: ids.length - added };
  }

  async removePerson(actor: Actor, id: string, runId: string, ctx: RequestContext): Promise<void> {
    const wf = await this.find(actor, id);
    const run = await this.prisma.campaignWorkflowRun.findFirst({ where: { id: runId, workflowId: wf.id } });
    if (!run) throw notFound('The person');
    if (run.status !== 'active') throw conflict('person_not_active', 'This person has already left the workflow.');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.engine.closeVisits(tx, [run.id], now, LEAVE_DETAIL.removed_by_admin as string);
      await tx.campaignWorkflowRun.update({ where: { id: run.id }, data: { status: 'stopped', stopReason: 'removed_by_admin', endedAt: now, dueAt: null, jumpTo: null } });
      await tx.campaignWorkflowMessage.updateMany({ where: { runId: run.id, status: 'queued' }, data: { status: 'skipped', detail: 'Left out: the person was removed from the workflow.' } });
      await this.audit.record(
        { action: 'campaigns.workflow.remove_person', actor, targetType: 'campaign_workflow', targetId: wf.id, target: wf.name, organizationId: wf.organizationId, details: { email: run.email } },
        ctx,
        tx,
      );
    });
  }

  // --- organisation settings -----------------------------------------------------

  async orgSettings(actor: Actor, organizationId?: string): Promise<WorkflowOrgSettingsDto> {
    const org = await resolveOrganization(this.prisma, actor, organizationId);
    const row = await this.outbox.settings(org);
    return { organizationId: org, allowInternalWebhooks: row.allowInternalWebhooks, secretLast4: row.secretLast4 };
  }

  async updateOrgSettings(actor: Actor, dto: UpdateWorkflowOrgSettingsDto, ctx: RequestContext): Promise<WorkflowOrgSettingsDto> {
    const org = await resolveOrganization(this.prisma, actor, dto.organizationId, 'manage');
    await this.outbox.settings(org);
    await this.prisma.campaignWorkflowSettings.update({ where: { organizationId: org }, data: { allowInternalWebhooks: dto.allowInternalWebhooks, updatedBy: actor.email } });
    await this.audit.record(
      { action: 'campaigns.workflow.settings', actor, targetType: 'organization', targetId: org, target: org, organizationId: org, details: { allowInternalWebhooks: dto.allowInternalWebhooks } },
      ctx,
    );
    return this.orgSettings(actor, org);
  }

  async rotateSecret(actor: Actor, organizationId: string | undefined, ctx: RequestContext): Promise<{ secret: string }> {
    const org = await resolveOrganization(this.prisma, actor, organizationId, 'manage');
    const secret = await this.outbox.rotateSecret(org, actor.email);
    await this.audit.record({ action: 'campaigns.workflow.secret_rotate', actor, targetType: 'organization', targetId: org, target: org, organizationId: org }, ctx);
    return { secret };
  }
}
