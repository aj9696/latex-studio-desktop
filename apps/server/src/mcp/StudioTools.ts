// Native tools on T3's existing authenticated MCP transport. No new listener,
// model-visible channel credential, or access to files outside the paper.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { McpInvocationContext } from "./McpInvocationContext.ts";
import { inStudio, studioAccess, studioVisible } from "../orchestration-v2/StudioPaper.ts";

const file = { type: "string", description: "Source path relative to the project root." };
const positive = { type: "integer", minimum: 1 };
const phrases = {
  type: "array", minItems: 1, maxItems: 8,
  items: { type: "string", minLength: 1, maxLength: 160 },
};
const tools = [
  {
    name: "latex_outline",
    description: "Get the current paper structure, files and snapshot for edits. Optionally focus one file.",
    properties: { file },
  },
  {
    name: "latex_read",
    description: "Read exact source and its snapshot. Optional 1-based inclusive start and end lines.",
    properties: { file, start: positive, end: positive },
    required: ["file"],
  },
  {
    name: "latex_search",
    description: "Find literal text across the working copy or in a file. Returns matching lines and snapshot.",
    properties: { query: { type: "string", minLength: 1 }, file, caseSensitive: { type: "boolean" }, limit: positive },
    required: ["query"],
  },
  {
    name: "latex_edit",
    description: "Prefer replace alone for the turn's active file. Use snapshot + edits instead for other files or subsequent revisions. Exact unique replacements only. Studio compiles and checks automatically. Correct failures only on recovery.action=correct with unchanged checks.",
    properties: {
      replace: {
        type: "array", minItems: 2, maxItems: 64, items: { type: "string" },
        description: "Flat list [old,new,old,new,...] for the original active file. Use minimal unique anchors. No snapshot or edits with this form.",
      },
      snapshot: { type: "string", minLength: 1 },
      checks: {
        type: "object", minProperties: 1, additionalProperties: false,
        properties: {
          preserve: { ...phrases, description: "Existing source literals whose counts must stay unchanged per file." },
          require: { ...phrases, description: "Exact source literals required in the edited files after the change." },
          pdf: {
            type: "object", additionalProperties: false,
            properties: {
              page: positive,
              contains: { ...phrases, description: "Text expected on this 1-based PDF page. Does not check appearance." },
            },
            required: ["page", "contains"],
          },
        },
      },
      edits: {
        type: "array", minItems: 1, maxItems: 32,
        items: {
          type: "object",
          properties: { file, oldText: { type: "string", minLength: 1 }, newText: { type: "string" } },
          required: ["file", "oldText", "newText"], additionalProperties: false,
        },
      },
    },
    required: [],
  },
  {
    name: "latex_git",
    description: "When asked about Git or drafting a commit message, check the open Studio project's local file status. Distinguishes staged, saved and unsaved changes. No file contents, history, remotes or writes.",
    properties: {},
  },
  {
    name: "latex_compile",
    description: "Wait for Studio's automatically compiled PDF. Returns current build status, diagnostics and snapshot. A pending or failed preview is not a successful edit.",
    properties: {},
  },
  {
    name: "latex_preview",
    description: "Inspect a rendered PDF page's text and geometry. Page numbers are 1-based. Request image=true only if the user asks for visual inspection of the page.",
    properties: { page: positive, image: { type: "boolean" } },
  },
  {
    name: "latex_packages",
    description: "Check installed and available LaTeX packages, document classes, fonts and bibliography styles by name or filename. Read-only. Use available files directly in latex_edit. Studio resolves dependencies during compilation.",
    properties: { names: { type: "array", minItems: 1, maxItems: 48, items: { type: "string", minLength: 1 } } },
    required: ["names"],
  },
];

const failure = (message: string) => new McpSchema.CallToolResult({
  isError: true,
  content: [{ type: "text", text: JSON.stringify({ ok: false, error: message }) }],
});

function result(response: string | undefined, imageRequested: boolean) {
  if (response) {
    try {
      const { dataUrl, ...body } = JSON.parse(response);
      const text = JSON.stringify(body);
      if (typeof body.ok !== "boolean" || Buffer.byteLength(text) > 96 * 1024) {
        return failure("Cannot read this response. Narrow the requested range or check the draft before continuing.");
      }
      const image = imageRequested && body.ok && typeof dataUrl === "string" &&
        /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(dataUrl);
      return new McpSchema.CallToolResult({
        isError: !body.ok,
        content: [
          { type: "text", text },
          ...(image && image[2] ? [{ type: "image" as const, mimeType: "image/" + image[1],
            data: new Uint8Array(Buffer.from(image[2], "base64")) }] : []),
        ],
      });
    } catch {
      return failure("Invalid desktop reply. Read the working copy before proceeding.");
    }
  }
  return failure("No current Studio response. Check the working copy before retrying any writes.");
}

export const registerStudioTools = Effect.gen(function* () {
  if (!inStudio) return;
  const server = yield* McpServer.McpServer;
  const sessions = Option.getOrUndefined(yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions));
  for (const { name, description, properties, required } of tools) {
    const write = name === "latex_edit";
    yield* server.addTool({
      tool: new McpSchema.Tool({
        name, description,
        inputSchema: { type: "object", properties, required: required ?? [], additionalProperties: false },
        annotations: { readOnlyHint: !write, openWorldHint: false },
      }),
      annotations: Context.make(McpSchema.EnabledWhen, () => {
        const fiber = Fiber.getCurrent();
        const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
        return !!scope && !scope.client && (!write || !scope.runtimeModeCeiling) &&
          studioVisible(scope.thread, write);
      }),
      handle: (payload) => Effect.gen(function* () {
        const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
        const caller = scope?.thread;
        const access = studioAccess(caller, write);
        if (!caller || !access || scope?.client || (write && scope?.runtimeModeCeiling))
          return failure("This Studio tool is unavailable for the current thread or permission mode.");
        const sameSession = () => sessions
          ? sessions.read(caller.threadId).pipe(Effect.map((session) =>
              !!session && session.providerSessionId === caller.providerSessionId &&
              session.providerInstanceId === caller.providerInstanceId && !session.subagent,
            ))
          : Effect.succeed(!write && name !== "latex_git");
        if (!(yield* sameSession()))
          return failure("This Studio tool belongs to a different session.");
        if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
            Object.keys(payload).some((key) => !Object.hasOwn(properties, key)) ||
            required?.some((key) => !Object.hasOwn(payload, key)))
          return failure("Use the declared arguments for " + name + ".");
        if (Buffer.byteLength(JSON.stringify(payload)) > 126 * 1024)
          return failure("Tool request exceeds the size limit. Use a smaller, targeted edit.");
        if (!(yield* access.current())) return failure("The originating Studio turn has ended or changed.");
        // The pipe may ask for permission again after a long compile. Re-enter
        // the calling fiber's services and interrupt the check with the RPC.
        const run = Effect.runPromiseWith(yield* Effect.context());
        const reauthorize = (signal: AbortSignal) => run(
          access.current().pipe(Effect.flatMap((current) => current ? sameSession() : Effect.succeed(false))),
          { signal },
        );
        const answer = yield* Effect.tryPromise((signal) => access.call(name, payload, signal, reauthorize)).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        if (name === "latex_git" && (!(yield* access.current()) || !(yield* sameSession())))
          return failure("The originating Studio turn has ended or changed.");
        return result(answer, name === "latex_preview" && "image" in payload && payload.image === true);
      }),
    });
  }
});
