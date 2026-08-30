import { config } from "./config.js";

/**
 * Fabric item-definition API, enough of it to read and write a semantic model
 * as TMDL over plain HTTP.
 *
 * This is a *setup* path, not part of the query pipeline. The pipeline stays
 * read-only and never loads this module — editing the model is something a
 * person does deliberately, with a diff in front of them.
 */

export interface DefinitionPart {
  path: string;
  payload: string;
  payloadType: "InlineBase64";
}

export class FabricError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    message: string,
  ) {
    super(message);
    this.name = "FabricError";
  }
}

function itemUrl(workspaceId: string, semanticModelId: string, action: string): string {
  return `${config.powerbi.fabricApiBase}/workspaces/${workspaceId}/semanticModels/${semanticModelId}/${action}`;
}

/**
 * Most of these calls answer 202 and finish in the background. Polling until the
 * operation reports a terminal state is the only way to know a push actually
 * landed — a 202 on its own means nothing has happened yet.
 */
async function awaitOperation(res: Response, accessToken: string, timeoutMs = 180_000): Promise<Response> {
  if (res.status !== 202) return res;

  const location = res.headers.get("Location");
  if (!location) throw new FabricError(202, "", "Accepted, but no Location header to poll.");

  let wait = Math.max(1, Number(res.headers.get("Retry-After") ?? "2")) * 1000;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, wait));

    const poll = await fetch(location, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (poll.status === 202) {
      wait = Math.min(wait * 2, 10_000);
      continue;
    }

    const text = await poll.clone().text();
    if (!poll.ok) throw new FabricError(poll.status, text, `Operation failed with ${poll.status}`);

    const state = JSON.parse(text || "{}") as { status?: string; error?: unknown };

    if (state.status === "Failed") {
      throw new FabricError(poll.status, text, `Operation failed: ${JSON.stringify(state.error ?? {})}`);
    }
    if (state.status === "Running" || state.status === "NotStarted") {
      wait = Math.min(wait * 2, 10_000);
      continue;
    }

    // Succeeded. The payload, if any, lives one hop further on.
    const result = await fetch(`${location.replace(/\/$/, "")}/result`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return result.ok ? result : poll;
  }

  throw new FabricError(202, "", `Operation did not finish within ${Math.round(timeoutMs / 1000)}s.`);
}

export async function getDefinition(
  accessToken: string,
  workspaceId: string,
  semanticModelId: string,
): Promise<DefinitionPart[]> {
  const res = await awaitOperation(
    await fetch(`${itemUrl(workspaceId, semanticModelId, "getDefinition")}?format=TMDL`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    }),
    accessToken,
  );

  const text = await res.text();
  if (!res.ok) throw new FabricError(res.status, text, `getDefinition failed with ${res.status}`);

  const parsed = JSON.parse(text) as { definition?: { parts?: DefinitionPart[] } };
  const parts = parsed.definition?.parts ?? [];
  if (parts.length === 0) throw new FabricError(res.status, text, "getDefinition returned no parts.");
  return parts;
}

export async function updateDefinition(
  accessToken: string,
  workspaceId: string,
  semanticModelId: string,
  parts: DefinitionPart[],
): Promise<void> {
  // updateDefinition replaces the whole definition rather than patching it, so
  // every part has to be sent back, not just the ones that changed.
  const res = await awaitOperation(
    await fetch(`${itemUrl(workspaceId, semanticModelId, "updateDefinition")}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ definition: { parts } }),
    }),
    accessToken,
  );

  if (!res.ok) {
    const text = await res.text();
    throw new FabricError(res.status, text, `updateDefinition failed with ${res.status}`);
  }
}

export function decodePart(part: DefinitionPart): string {
  return Buffer.from(part.payload, "base64").toString("utf8");
}

export function encodePart(path: string, content: string): DefinitionPart {
  return { path, payload: Buffer.from(content, "utf8").toString("base64"), payloadType: "InlineBase64" };
}
