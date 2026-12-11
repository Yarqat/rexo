import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { segmentAfter } from "@/lib/server/sharing-routes";
import { deleteTemplate, isTemplateId, updateTemplate } from "@/lib/server/templates";

function templateId(url: URL): string {
  const id = segmentAfter(url, "templates");
  if (!isTemplateId(id)) throw new HttpError(404, "template_not_found", "That saved reply no longer exists.");
  return id;
}

export const PATCH = authed(async ({ request, url, session }) => {
  const id = templateId(url);
  const body = await readJson<{ name?: unknown; subject?: unknown; html?: unknown }>(request, 64 * 1024);
  return json(await updateTemplate(session.address, id, body));
});

export const DELETE = authed(async ({ url, session }) => {
  const id = templateId(url);
  if (!(await deleteTemplate(session.address, id))) throw new HttpError(404, "template_not_found", "That saved reply no longer exists.");
  return json({ ok: true });
});
