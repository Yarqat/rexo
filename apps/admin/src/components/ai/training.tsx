"use client";

import { BookOpen, MessageSquareQuote, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, FormDialog } from "@/components/dialog";
import { EmptyState, QueryView } from "@/components/states";
import { useToast } from "@/components/toast";
import { Button, Card, CardHeader, FormError, IconButton, TextAreaField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import { AI_FIELD_LIMITS, type ExampleReply, type SavedAnswer } from "@/lib/api/ai-types";
import { useAction, useQuery } from "@/lib/hooks";

function tooLong(value: string, max: number): string | undefined {
  return value.length > max ? `Use ${max.toLocaleString("en")} characters or fewer (now ${value.length.toLocaleString("en")}).` : undefined;
}

function SavedAnswerDialog({ domainId, answer, onClose, onSaved }: { domainId: string; answer: SavedAnswer | null; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(answer?.title ?? "");
  const [body, setBody] = useState(answer?.body ?? "");
  const [errors, setErrors] = useState<{ title?: string; body?: string }>({});
  const save = useAction(() =>
    answer ? api.ai.savedAnswers.update(answer.id, { title: title.trim(), body: body.trim() }) : api.ai.savedAnswers.create(domainId, { title: title.trim(), body: body.trim() }),
  );
  const submit = async () => {
    const next = {
      title: !title.trim() ? "Enter a short title, such as “Opening hours”." : tooLong(title, AI_FIELD_LIMITS.savedAnswerTitle),
      body: !body.trim() ? "Enter the answer." : tooLong(body, AI_FIELD_LIMITS.savedAnswerBody),
    };
    setErrors(next);
    if (next.title || next.body) return;
    const result = await save.run();
    if (result.ok) onSaved();
  };
  return (
    <FormDialog open onClose={onClose} onSubmit={() => void submit()} title={answer ? "Change saved answer" : "New saved answer"} submitLabel="Save" busy={save.busy} size="lg">
      <TextField label="Title" value={title} onChange={setTitle} placeholder="Opening hours" error={errors.title ?? save.error?.fields.title} />
      <TextAreaField
        label="Answer"
        value={body}
        onChange={setBody}
        rows={8}
        placeholder="We are open Monday to Friday, 9am to 5pm, and on Saturdays from 10am to 2pm."
        error={errors.body ?? save.error?.fields.body}
        hint="People can insert this as it is, and the assistant uses its facts and wording when a reply needs them."
      />
      <FormError error={save.error} known={["title", "body"]} />
    </FormDialog>
  );
}

/** Canned replies for one domain. */
export function SavedAnswersCard({ domainId }: { domainId: string }) {
  const toast = useToast();
  const list = useQuery(`ai-saved:${domainId}`, () => api.ai.savedAnswers.list(domainId));
  const [editing, setEditing] = useState<SavedAnswer | "new" | null>(null);
  const [deleting, setDeleting] = useState<SavedAnswer | null>(null);
  return (
    <Card>
      <CardHeader
        title="Saved answers"
        description="Answers to questions you get often. People can insert one directly in webmail, and the assistant draws on them."
        actions={
          <Button size="sm" icon={Plus} onClick={() => setEditing("new")}>
            New answer
          </Button>
        }
      />
      <QueryView query={list} compact>
        {(data) =>
          data.items.length === 0 ? (
            <EmptyState compact icon={BookOpen} title="No saved answers yet">
              Add your prices, opening hours, delivery times or anything else people ask about again and again.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {data.items.map((answer) => (
                <li key={answer.id} className="flex items-start gap-3 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{answer.title}</p>
                    <p className="prose-body mt-0.5 line-clamp-2 whitespace-pre-line text-sm text-muted">{answer.body}</p>
                  </div>
                  <IconButton icon={Pencil} label={`Change ${answer.title}`} onClick={() => setEditing(answer)} />
                  <IconButton icon={Trash2} tone="danger" label={`Delete ${answer.title}`} onClick={() => setDeleting(answer)} />
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
      {editing ? (
        <SavedAnswerDialog
          domainId={domainId}
          answer={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            toast("The saved answer was saved.");
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this saved answer?"
        confirmLabel="Delete"
        onConfirm={async () => {
          if (!deleting) return;
          await api.ai.savedAnswers.remove(deleting.id);
          toast(`“${deleting.title}” was deleted.`);
          list.reload();
        }}
      >
        <strong>{deleting?.title}</strong> will no longer be offered in webmail or used for drafts.
      </ConfirmDialog>
    </Card>
  );
}

function ExampleDialog({ domainId, example, onClose, onSaved }: { domainId: string; example: ExampleReply | null; onClose: () => void; onSaved: () => void }) {
  const [incoming, setIncoming] = useState(example?.incoming ?? "");
  const [reply, setReply] = useState(example?.reply ?? "");
  const [errors, setErrors] = useState<{ incoming?: string; reply?: string }>({});
  const save = useAction(() =>
    example
      ? api.ai.examples.update(example.id, { incoming: incoming.trim(), reply: reply.trim() })
      : api.ai.examples.create(domainId, { incoming: incoming.trim(), reply: reply.trim() }),
  );
  const submit = async () => {
    const next = {
      incoming: tooLong(incoming, AI_FIELD_LIMITS.exampleText),
      reply: !reply.trim() ? "Paste a reply your team wrote." : tooLong(reply, AI_FIELD_LIMITS.exampleText),
    };
    setErrors(next);
    if (next.incoming || next.reply) return;
    const result = await save.run();
    if (result.ok) onSaved();
  };
  return (
    <FormDialog open onClose={onClose} onSubmit={() => void submit()} title={example ? "Change example reply" : "New example reply"} submitLabel="Save" busy={save.busy} size="lg">
      <TextAreaField
        label="The message it answered (optional)"
        value={incoming}
        onChange={setIncoming}
        rows={4}
        error={errors.incoming ?? save.error?.fields.incoming}
        hint="Helps the assistant see what kind of message this reply suits."
      />
      <TextAreaField
        label="The reply"
        value={reply}
        onChange={setReply}
        rows={8}
        error={errors.reply ?? save.error?.fields.reply}
        hint="A real reply that shows how you write. Remove personal details first: the assistant copies the style, not the facts."
      />
      <FormError error={save.error} known={["incoming", "reply"]} />
    </FormDialog>
  );
}

/** Example replies that show the assistant how this domain writes. */
export function ExamplesCard({ domainId }: { domainId: string }) {
  const toast = useToast();
  const list = useQuery(`ai-examples:${domainId}`, () => api.ai.examples.list(domainId));
  const [editing, setEditing] = useState<ExampleReply | "new" | null>(null);
  const [deleting, setDeleting] = useState<ExampleReply | null>(null);
  return (
    <Card>
      <CardHeader
        title="Example replies"
        description="Two to five good replies teach the assistant your length, tone and phrasing better than any description."
        actions={
          <Button size="sm" icon={Plus} onClick={() => setEditing("new")}>
            New example
          </Button>
        }
      />
      <QueryView query={list} compact>
        {(data) =>
          data.items.length === 0 ? (
            <EmptyState compact icon={MessageSquareQuote} title="No examples yet">
              Paste a few replies your team is happy with.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {data.items.map((example) => (
                <li key={example.id} className="flex items-start gap-3 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    {example.incoming ? <p className="line-clamp-1 text-[0.8125rem] text-muted">Answering: {example.incoming}</p> : null}
                    <p className="prose-body mt-0.5 line-clamp-3 whitespace-pre-line text-sm">{example.reply}</p>
                  </div>
                  <IconButton icon={Pencil} label="Change this example" onClick={() => setEditing(example)} />
                  <IconButton icon={Trash2} tone="danger" label="Delete this example" onClick={() => setDeleting(example)} />
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
      {editing ? (
        <ExampleDialog
          domainId={domainId}
          example={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            toast("The example was saved.");
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this example?"
        confirmLabel="Delete"
        onConfirm={async () => {
          if (!deleting) return;
          await api.ai.examples.remove(deleting.id);
          toast("The example was deleted.");
          list.reload();
        }}
      >
        The assistant will no longer use it as a guide.
      </ConfirmDialog>
    </Card>
  );
}
