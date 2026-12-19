/**
 * Workflow, tag and event endpoints (apps/api/src/campaigns/workflows.controller.ts,
 * tags.controller.ts). index.ts mounts them as `api.workflows` and `api.tags`.
 */

import type { Subscriber, TestSendResult } from "./campaigns-types";
import type { Http } from "./client";
import type { Ok, Paged } from "./types";
import type {
  AddPeopleInput,
  AddPeopleResult,
  Audience,
  CampaignEventInput,
  CampaignEventResult,
  CampaignTag,
  PeopleParams,
  SubscriberTagsInput,
  TagInput,
  Workflow,
  WorkflowCreateInput,
  WorkflowGraphInput,
  WorkflowInput,
  WorkflowListParams,
  WorkflowOrgSettings,
  WorkflowPerson,
  WorkflowPersonDetail,
  WorkflowPreview,
  WorkflowReport,
  WorkflowSecret,
  WorkflowSummary,
  WorkflowTemplate,
} from "./workflows-types";

const id = (value: string) => encodeURIComponent(value);

export function createWorkflowsApi(http: Http) {
  const base = (workflowId: string) => `/campaign-workflows/${id(workflowId)}`;
  const step = (workflowId: string, stepId: string) => `${base(workflowId)}/steps/${id(stepId)}`;
  return {
    list: (params?: WorkflowListParams) => http.get<Paged<WorkflowSummary>>("/campaign-workflows", { query: params }),
    templates: () => http.get<WorkflowTemplate[]>("/campaign-workflows/templates"),
    get: (workflowId: string) => http.get<Workflow>(base(workflowId)),
    create: (input: WorkflowCreateInput) => http.post<Workflow>("/campaign-workflows", { body: input }),
    /** Settings. The list changes only while off and before anyone has been through it. */
    update: (workflowId: string, input: WorkflowInput) => http.patch<Workflow>(base(workflowId), { body: input }),
    /** Trigger and steps in one go. 409 `workflow_changed` when the version is old; 400 for a broken graph or, while on, problems. */
    saveGraph: (workflowId: string, input: WorkflowGraphInput) => http.put<Workflow>(`${base(workflowId)}/graph`, { body: input }),
    duplicate: (workflowId: string) => http.post<Workflow>(`${base(workflowId)}/duplicate`),
    remove: (workflowId: string) => http.delete<Ok>(base(workflowId)),
    /** 422 `workflow_not_ready` says what is missing. */
    activate: (workflowId: string, audience: Audience) => http.post<Workflow>(`${base(workflowId)}/activate`, { body: { audience } }),
    pause: (workflowId: string) => http.post<Workflow>(`${base(workflowId)}/pause`),
    resume: (workflowId: string) => http.post<Workflow>(`${base(workflowId)}/resume`),
    /** Turns it off: everyone in it leaves. */
    deactivate: (workflowId: string) => http.post<Workflow>(`${base(workflowId)}/deactivate`),
    preview: (workflowId: string, stepId: string, subscriberId?: string) =>
      http.post<WorkflowPreview>(`${step(workflowId, stepId)}/preview`, { body: subscriberId ? { subscriberId } : {} }),
    test: (workflowId: string, stepId: string, to: string[]) => http.post<TestSendResult>(`${step(workflowId, stepId)}/test`, { body: { to } }),
    report: (workflowId: string) => http.get<WorkflowReport>(`${base(workflowId)}/report`),
    people: (workflowId: string, params?: PeopleParams) => http.get<Paged<WorkflowPerson>>(`${base(workflowId)}/people`, { query: params }),
    person: (workflowId: string, runId: string) => http.get<WorkflowPersonDetail>(`${base(workflowId)}/people/${id(runId)}`),
    /** Adds people by hand (the workflow must be on or paused). */
    addPeople: (workflowId: string, input: AddPeopleInput) => http.post<AddPeopleResult>(`${base(workflowId)}/people`, { body: input }),
    removePerson: (workflowId: string, runId: string) => http.delete<Ok>(`${base(workflowId)}/people/${id(runId)}`),
    settings: (organizationId?: string) =>
      http.get<WorkflowOrgSettings>("/campaign-workflow-settings", { query: organizationId ? { organizationId } : undefined }),
    /** Organisation administrators only. */
    updateSettings: (input: { organizationId?: string; allowInternalWebhooks: boolean }) =>
      http.put<WorkflowOrgSettings>("/campaign-workflow-settings", { body: input }),
    /** Organisation administrators only; the new secret is shown once. */
    rotateSecret: (organizationId?: string) =>
      http.post<WorkflowSecret>("/campaign-workflow-settings/secret", { body: organizationId ? { organizationId } : {} }),
  };
}

export function createTagsApi(http: Http) {
  return {
    list: (organizationId?: string) => http.get<CampaignTag[]>("/campaign-tags", { query: organizationId ? { organizationId } : undefined }),
    create: (input: TagInput) => http.post<CampaignTag>("/campaign-tags", { body: input }),
    /** Removes the tag from everyone who has it. */
    remove: (tagId: string) => http.delete<Ok>(`/campaign-tags/${id(tagId)}`),
    /** Adds and removes tags on one subscriber; unknown names are created. */
    setOnSubscriber: (subscriberId: string, input: SubscriberTagsInput) =>
      http.post<Subscriber>(`/campaign-subscribers/${id(subscriberId)}/tags`, { body: input }),
    /** Posts an event for workflows with an event trigger (usually done by scripts with an API token). */
    postEvent: (input: CampaignEventInput) => http.post<CampaignEventResult>("/campaign-events", { body: input }),
  };
}

export type WorkflowsApi = ReturnType<typeof createWorkflowsApi>;
export type TagsApi = ReturnType<typeof createTagsApi>;
