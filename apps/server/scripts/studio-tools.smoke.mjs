// Run from apps/server with the pinned Node version. No desktop, model, HTTP
// credentials, real files, or T3 state. Exercise real MCP registration and IPC.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { McpServer, McpSchema } from "effect/ai";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";

const key = randomUUID(), endpoint = randomUUID();
const packets = [], published = [];
let paperReply = { paper: '{"snapshot":"test-1"}' };
let afterPreflight = (id) => id;
let rejectEdit;
let afterPublish = { ok:true, changed:true, status:"rendered", snapshot:"test-2" };
const pipe = createServer((connection) => {
  let buffer = "", pending;
  connection.setEncoding("utf8");
  connection.on("error", () => {});
  connection.on("data", (chunk) => {
    buffer += chunk;
    if (!buffer.endsWith("\n")) return;
    const body = JSON.parse(buffer);
    buffer = "";
    if (pending) {
      assert.deepEqual(body, {authorized: pending});
      published.push(pending);
      connection.end(JSON.stringify(afterPublish) + "\n");
      return;
    }
    const { secret, ...request } = body;
    assert(secret === key);
    packets.push(request);
    if (request.tool === "latex_edit") {
      if (rejectEdit) {
        connection.end(JSON.stringify(rejectEdit) + "\n");
        return;
      }
      pending = request.id;
      const challenge = JSON.stringify({ authorize: afterPreflight(request.id) });
      connection.write(challenge.slice(0,12));
      setImmediate(() => connection.write(challenge.slice(12) + "\n"));
      return;
    }
    if (request.args?.query === "wait") return;
    const reply = !request.tool
      ? paperReply
      : request.tool === "latex_preview"
        ? { ok: true, dataUrl: "data:image/png;base64,QUJD" }
        : {ok:true,snapshot:"test-2"};
    connection.end(JSON.stringify(reply)+"\n");
  });
});
await new Promise((done) => pipe.listen("\\\\.\\pipe\\latex-studio-" + endpoint, done));
try {
  process.env.STUDIO_PAPER_LINK = endpoint + ":" + key;
  const { beginStudioTurn, noteStudioScope, studioPaper, studioPreflight } = await import("../src/orchestration-v2/StudioPaper.ts");
  const { registerStudioTools } = await import("../src/mcp/StudioTools.ts");
  const { McpInvocationContext } = await import("../src/mcp/McpInvocationContext.ts");
  const { buildCodexAdditionalContext: context } = await import("../src/provider/CodexDeveloperInstructions.ts");
  const runtime = { model: "test-local", reasoningEffort: "high" };
  const tools = { browser: true, device: true };
  const standard = context(runtime, tools);
  const writing = context(runtime, { ...tools, paper: true });
  assert.deepEqual(standard, context(runtime, { ...tools, paper: false }));
  assert.deepEqual(standard.t3_code_tools, writing.t3_code_tools);
  assert.match(standard.t3_code_runtime.value, /pull_request_linking/);
  assert.doesNotMatch(writing.t3_code_runtime.value, /pull_request_linking/);
  assert.match(writing.t3_code_runtime.value, /test-local/);
  assert.match(writing.t3_code_orchestration_01.value, /request_secret/);
  assert.ok(Buffer.byteLength(JSON.stringify(writing)) < Buffer.byteLength(JSON.stringify(standard)));
  assert.equal(process.env.STUDIO_PAPER_LINK, undefined);
  const caller = {threadId:"thread",providerSessionId:"session",providerInstanceId:"codex"};
  let session = caller;
  const scope = {thread:caller,client:undefined,capabilities:new Set(),requestNamespace:"session",environmentId:"offline",issuedAt:1};
  const turn = {
    message: {messageId:"id",text:"Add a watermark",createdBy:"user",creationSource:"web",attachments:[]},
    runtimePolicy:{cwd:process.cwd(),interactionMode:"default",runtimeMode:"auto-accept-edits"},
    driver:"codex",delegated:false,
  };
  // Check both the immediate dispatch gate and the second read when a
  // queued turn actually starts. Neither step grants native tool access.
  const check = (cwd = process.cwd()) => studioPreflight(cwd, "current", new AbortController().signal);
  assert.equal(await check(process.cwd() + "-different"), undefined);
  assert.equal(packets.length, 0);
  paperReply = {};
  assert.equal(await check(), undefined);
  assert.deepEqual(packets[0], { cwd: process.cwd(), id: "current", text: "", edit: false, preflight: true });
  for (const blocked of ["conflict", "failed"]) {
    paperReply = { blocked };
    const pause = await check();
    assert.equal(pause?.blocked, blocked);
    assert.match(pause.message, /View changes in Studio.*Plan/);
    paperReply = { blocked, paper: '{"build":"failed","source":"private"}' };
    assert.deepEqual(await studioPaper(turn), pause);
    const plan = await studioPaper({...turn, runtimePolicy: {...turn.runtimePolicy, interactionMode:"plan"}});
    assert.equal(plan[0].key, "studio_paper_1");
  }
  paperReply = {paper: '{"build":"blocked"}'};
  assert.equal((await check()).blocked, "conflict");
  assert.equal((await studioPaper(turn)).blocked, "conflict");
  for (const build of ["failed", "pending", "resolved"]) {
    // A failed author compile is a normal, repairable request. Source contents
    // cannot impersonate the desktop's own stop signal.
    paperReply = { paper: JSON.stringify({build, source:{blocked:"conflict",build:"blocked"}}) };
    assert.equal(await check(), undefined);
    assert.equal((await studioPaper(turn))[0].key, "studio_paper_1");
  }
  assert(packets.every(p => !p.edit && !p.tool));
  packets.length = 0;
  paperReply = { paper: '{"snapshot":"test-1"}' };
  const read = await studioPaper(turn);
  assert.equal(read[0].key,"studio_paper_1");
  assert.equal(packets[0].edit,false);
  assert.equal(packets[0].tool,undefined);
  const client = McpSchema.McpServerClient.of({
    clientId:1,clientCapabilities:{},clientInfo:{name:"test",version:"1"},protocolVersion:"2025-06-18",
    initializePayload:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"test", version:"1"}},
    getClient:Effect.die("unused"),
  });
  const verify = Effect.gen(function* () {
    yield* registerStudioTools;
    const server = yield* McpServer.McpServer;
    const list = (invocation) => Effect.sync(() => server.tools.filter((entry) =>
      Context.get(entry.annotations,McpSchema.EnabledWhen)(client.initializePayload),
    ).map((entry)=>entry.tool.name)).pipe(Effect.provideService(McpInvocationContext, invocation));
    const ask = (name,args,invocation=scope) => server.callTool({name,arguments:args}).pipe(
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provideService(McpInvocationContext,invocation),
      Effect.orElseSucceed(()=>({isError:true})),
    );
    const edit={snapshot:"test-1",edits:[{file:"main.tex",oldText:"A",newText:"B"}]};
    noteStudioScope("thread","codex",turn.runtimePolicy,false);
    assert.deepEqual((yield* list(scope)).sort(), ["latex_compile","latex_edit","latex_git","latex_outline","latex_packages","latex_preview","latex_read","latex_search"]);
    assert((yield* ask("latex_git",{})).isError);
    assert.deepEqual(yield* list({...scope,thread:undefined,client:{}}),[]);
    assert.deepEqual(yield* list({...scope,thread:{...caller,subagent:true}}),[]);
    assert((yield* ask("latex_edit",edit)).isError);
    let enabled=true;
    const start=()=>beginStudioTurn("thread","codex",turn,()=>Effect.succeed(enabled));
    let close=start();
    const response=yield* ask("latex_edit",edit);
    assert(!response.isError,JSON.stringify(response));
    assert(packets.at(-1).edit);
    assert.equal(packets.at(-1).threadId,"thread");
    assert.equal(packets.at(-1).tool,"latex_edit");
    assert.deepEqual(packets.at(-1).args,edit);
    assert.deepEqual(published,[packets.at(-1).id]);
    assert((yield* ask("latex_edit",edit,{...scope,thread:{...caller,threadId:"other"}})).isError);
    assert((yield* ask("latex_edit",edit,{...scope,thread:{...caller,providerInstanceId:"other"}})).isError);
    assert((yield* ask("latex_edit",{...edit,cwd:"other"})).isError);
    assert((yield* ask("latex_edit",edit,{...scope,runtimeModeCeiling:"approval-required"})).isError);
    assert.equal(packets.length,2);
    close();
    // These changes happen after the first check but before publication.
    close=start();
    afterPreflight=(id)=>{ enabled=false; return id; };
    assert((yield* ask("latex_edit",edit)).isError);
    enabled=true;
    assert((yield* ask("latex_edit",edit)).isError);
    enabled=true;
    close();
    close=start();
    afterPreflight=(id)=>{ session={...caller,providerSessionId:"replaced"}; return id; };
    assert((yield* ask("latex_edit",edit)).isError);
    session=caller;
    close();
    close=start();
    afterPreflight=()=>randomUUID();
    assert((yield* ask("latex_edit",edit)).isError);
    afterPreflight=(id)=>id;
    assert.equal(packets.length,5);
    assert.deepEqual(published,[packets[1].id]);
    assert.equal((yield* ask("latex_preview",{image:true})).content[1].type,"image");
    assert.equal((yield* ask("latex_preview",{})).content.length,1);
    assert.equal(packets.at(-1).edit,false);
    const beforeGit = packets.length;
    assert((yield* ask("latex_git",{command:"push"})).isError);
    assert((yield* ask("latex_git",{cwd:"other"})).isError);
    assert((yield* ask("latex_git",{},{...scope,client:{}})).isError);
    assert((yield* ask("latex_git",{},{...scope,thread:{...caller,subagent:true}})).isError);
    assert((yield* ask("latex_git",{},{...scope,thread:{...caller,providerSessionId:"other"}})).isError);
    assert.equal(packets.length,beforeGit);
    assert(!(yield* ask("latex_git",{})).isError);
    assert.equal(packets.at(-1).tool,"latex_git");
    assert.equal(packets.at(-1).edit,false);
    enabled=false;
    assert((yield* ask("latex_git",{})).isError);
    assert((yield* ask("latex_edit",edit)).isError);
    close();
    // Revoke the direct turn while the desktop is inspecting Git. Never
    // release the resulting metadata through the old grant.
    const stopGit=beginStudioTurn("thread","codex",turn,()=>Effect.sync(
      ()=>packets.length===beforeGit+1,
    ));
    assert((yield* ask("latex_git",{})).isError);
    assert.equal(packets.length,beforeGit+2);
    stopGit();
    const claude={...caller,providerInstanceId:"claudeAgent",providerSessionId:"claude-plan"};
    const claudeScope={...scope,thread:claude};
    session=claude;
    const plan={...turn,driver:"claudeAgent",runtimePolicy:{...turn.runtimePolicy,interactionMode:"plan"}};
    const stopPlan=beginStudioTurn("thread","claudeAgent",plan,()=>Effect.succeed(true));
    assert((yield* list(claudeScope)).includes("latex_git"));
    assert(!(yield* list(claudeScope)).includes("latex_edit"));
    assert(!(yield* ask("latex_git",{},claudeScope)).isError);
    stopPlan();
    assert((yield* ask("latex_git",{},claudeScope)).isError);
    session=caller;
    for (const override of [{interactionMode:"plan"},{runtimeMode:"approval-required"},{maxRuntimeMode:"auto-accept-edits"},{sandboxPolicy:{}}]) {
      const mode={...turn,runtimePolicy:{...turn.runtimePolicy,...override}};
      const stop=beginStudioTurn("thread","codex",mode,()=>Effect.succeed(true));
      assert(!(yield* list(scope)).includes("latex_edit"));
      assert((yield* ask("latex_edit",edit)).isError);
      assert(!(yield* ask("latex_read",{file:"main.tex"})).isError);
      stop();
    }
    assert.equal(packets.filter(p=>p.edit).length,4);
    let stopReplacement;
    const stopOld=beginStudioTurn("thread","codex",turn,()=>Effect.succeed(true));
    afterPreflight=(id)=>{
      stopReplacement=beginStudioTurn("thread","codex",turn,()=>Effect.succeed(true));
      return id;
    };
    assert((yield* ask("latex_edit",edit)).isError);
    stopOld();
    stopReplacement();
    assert.deepEqual(published,[packets[1].id]);
    assert((yield* ask("latex_read",{file:"main.tex"})).isError);
    afterPreflight=(id)=>id;
    enabled=true;
    const change=(newText)=>({...edit,edits:[{...edit.edits[0],newText}]});
    const checks={preserve:["X","Y"], require:["B"], pdf:{page:1,contains:["B"]}};
    const schema=server.tools.find(({tool})=>tool.name==="latex_edit").tool.inputSchema;
    assert(schema.properties.snapshot && schema.properties.edits && schema.properties.replace);
    assert(!schema.required?.includes("snapshot") && !schema.required?.includes("edits"));
    assert.equal(schema.properties.checks.properties.preserve.maxItems,8);
    assert.equal(schema.properties.checks.properties.require.items.maxLength,160);
    assert.equal(schema.properties.checks.properties.pdf.properties.page.minimum,1);
    const reply=(result)=>JSON.parse(result.content[0].text);
    const failure={ok:false, changed:false, snapshot:edit.snapshot, status:"failed",
      diagnostics:[{file:"main.tex",line:8,message:"Unknown command"}]};
    const writes=()=>packets.filter(p=>p.edit).length;
    // Correction is model-driven. No failed proposal is replayed automatically.
    close=start();
    const initial=writes();
    rejectEdit=failure;
    const first=reply(yield* ask("latex_edit",{...change("B1"),checks}));
    assert.deepEqual(first.diagnostics,failure.diagnostics);
    assert.equal(first.recovery.action,"correct");
    assert.equal(first.recovery.remaining,2);
    assert.equal(writes(),initial+1);
    assert.equal(reply(yield* ask("latex_edit",edit)).recovery.remaining,1);
    assert.equal(writes(),initial+1,"a correction cannot silently drop checks");
    rejectEdit=undefined;
    const reordered={...checks,preserve:["Y","X"]};
    assert(!(yield* ask("latex_edit",{...edit,checks:reordered})).isError);
    assert.equal(writes(),initial+2);
    afterPublish={...afterPublish,snapshot:"test-3"};
    assert(!(yield* ask("latex_edit",{...change("C"),snapshot:"test-2"})).isError);
    assert.equal(writes(),initial+3,"a second, distinct edit can use the new revision");
    close();
    close=start();
    const beforeLimit=writes();
    for (const [index,status] of ["invalid_edit","failed","check_failed"].entries()) {
      rejectEdit={...failure,status};
      const result=reply(yield* ask("latex_edit",change("B"+index)));
      assert.equal(result.recovery.remaining,2-index);
      assert.equal(result.recovery.action,index<2?"correct":"stop");
    }
    assert((yield* ask("latex_edit",edit)).isError);
    assert.equal(writes(),beforeLimit+3);
    close();
    close=start();
    const pair=[...edit.edits,{file:"intro.tex",oldText:"old",newText:"new"}];
    assert((yield* ask("latex_edit",{...edit,edits:pair})).isError);
    const duplicate=reply(yield* ask("latex_edit",{...edit,edits:pair.toReversed()}));
    assert.equal(duplicate.recovery.action,"stop");
    assert.equal(writes(),beforeLimit+4);
    close();
    close=start();
    const beforeRace=writes();
    rejectEdit=undefined;
    const raced=yield* Effect.all([ask("latex_edit",edit),ask("latex_edit",edit)],{concurrency:2});
    assert.equal(raced.filter(x=>!x.isError).length,1);
    assert.equal(writes(),beforeRace+1,"parallel tool calls cannot publish the same batch twice");
    assert((yield* ask("latex_edit",edit)).isError);
    assert.equal(writes(),beforeRace+1,"already-published revision cannot be replayed");
    close();
    for (const uncertain of [
      {...failure,status:"timeout"}, {...failure,status:"stale"}, {...failure,snapshot:"other"},
      {...failure,changed:true}, {...failure,workingCopyChanged:true}, {ok:false,status:"pending"},
    ]) {
      close=start();
      rejectEdit=uncertain;
      const before=writes();
      assert.equal(reply(yield* ask("latex_edit",edit)).recovery.action,"stop");
      assert((yield* ask("latex_edit",change("C"))).isError);
      assert(!(yield* ask("latex_read",{file:"main.tex"})).isError);
      assert.equal(writes(),before+1);
      close();
    }
    close=start();
    const beforeAuth=writes();
    rejectEdit=undefined;
    afterPublish=failure; // Incorrectly labelled as repairable AFTER authorization.
    assert.equal(reply(yield* ask("latex_edit",edit)).recovery.action,"stop");
    assert((yield* ask("latex_edit",change("C"))).isError);
    assert.equal(writes(),beforeAuth+1);
    close();
    const short = {replace:["old","new","another","replacement"],checks};
    const expanded = {
      snapshot: edit.snapshot,
      edits: [
        {file:"main.tex",oldText:"old",newText:"new"},
        {file:"main.tex",oldText:"another",newText:"replacement"},
      ],
      checks,
    };
    const context = (active = "main.tex") => ({
      paper:JSON.stringify({snapshot:edit.snapshot,source:{active,root:"main.tex"}}),
    });
    const openPaper = (input = turn, response = context()) => Effect.gen(function* () {
      paperReply = response;
      yield* Effect.promise(() => studioPaper(input));
      return beginStudioTurn("thread","codex",input,()=>Effect.succeed(enabled));
    });
    const refused = (args, invocation = scope) => Effect.gen(function* () {
      const before = writes();
      assert((yield* ask("latex_edit",args,invocation)).isError, "unexpected write access");
      assert.equal(writes(),before,"invalid input must not reach the private edit pipe");
    });
    rejectEdit = undefined;
    afterPublish = {ok:true,changed:true,status:"rendered",snapshot:"test-2"};
    close = yield* openPaper();
    assert(!(yield* ask("latex_edit",short)).isError);
    assert.deepEqual(packets.at(-1).args,expanded);
    assert.equal(published.at(-1),packets.at(-1).id);
    yield* refused({replace:["new","next"]});
    afterPublish = {...afterPublish,snapshot:"test-3"};
    assert(!(yield* ask("latex_edit",{...change("after"),snapshot:"test-2"})).isError);
    afterPublish = {...afterPublish,snapshot:"test-2"};
    close();
    close = yield* openPaper();
    const noWrite = writes();
    for (const left of [2,1,0]) {
      const invalid = reply(yield* ask("latex_edit",{replace:["old"]}));
      assert.equal(invalid.recovery.action,left ? "correct" : "stop");
      assert.equal(invalid.recovery.remaining,left);
    }
    yield* refused(short);
    assert.equal(writes(),noWrite);
    close();
    yield* refused(short);
    close = start();
    yield* refused(short);
    close();
    paperReply = context();
    yield* Effect.promise(() => studioPaper({...turn}));
    close = start();
    yield* refused(short);
    close();
    for (const missing of [{}, {paper:'{"snapshot":"test-1","source":{}}'}, {paper:'{"source":{"active":"main.tex"}}'}]) {
      // Even a prior successful read of the same message must be invalidated.
      paperReply = context();
      yield* Effect.promise(() => studioPaper(turn));
      close = yield* openPaper(turn,missing);
      yield* refused(short);
      close();
    }
    for (const args of [
      {}, {checks}, {edits:edit.edits}, {snapshot:edit.snapshot}, {replace:[]},
      {replace:["one"]}, {replace:["a","b","c"]}, {replace:["a",2]},
      {replace:["  ","added"]}, {replace:["a","x".repeat(126*1024-70)]},
      {replace:Array(66).fill("x")}, {...short,file:"main.tex"},
      {...short,snapshot:edit.snapshot}, {...short,edits:edit.edits}, {...short,...edit},
    ]) {
      close = yield* openPaper();
      yield* refused(args);
      close();
    }

    // The correction must keep its original file, snapshot and checks even
    // when unrelated reads have observed a different revision.
    close = yield* openPaper(turn,context("sections/data.tex"));
    rejectEdit = {...failure,status:"check_failed"};
    assert.equal(reply(yield* ask("latex_edit",short)).recovery.action,"correct");
    assert.deepEqual(packets.at(-1).args,{
      ...expanded,edits:expanded.edits.map(row=>({...row,file:"sections/data.tex"})),
    });
    const newer = reply(yield* ask("latex_read",{file:"main.tex"}));
    assert.equal(newer.snapshot,"test-2");
    paperReply = {paper:'{"snapshot":"test-2","source":{"active":"main.tex"}}'};
    yield* Effect.promise(() => studioPaper({...turn,message:{...turn.message,messageId:"other"}}));
    rejectEdit = undefined;
    yield* refused({replace:["old","narrow"]});
    assert(!(yield* ask("latex_edit",{replace:["old","narrow"],checks})).isError);
    assert.deepEqual(packets.at(-1).args,{
      snapshot:edit.snapshot,edits:[{file:"sections/data.tex",oldText:"old",newText:"narrow"}],checks,
    });
    close();
    close = yield* openPaper();
    rejectEdit = failure;
    assert.equal(reply(yield* ask("latex_edit",short)).recovery.action,"correct");
    yield* refused({...expanded,edits:expanded.edits.toReversed()});
    close();
    close = yield* openPaper();
    rejectEdit = {...failure,status:"stale"};
    assert.equal(reply(yield* ask("latex_edit",short)).recovery.action,"stop");
    yield* refused({...short,replace:["a","b"]});
    close();
    rejectEdit = undefined;
    close = yield* openPaper();
    assert(!(yield* ask("latex_edit",{replace:["old",""]})).isError);
    assert.deepEqual(packets.at(-1).args,{snapshot:edit.snapshot,edits:[{file:"main.tex",oldText:"old",newText:""}]});
    afterPublish = {...afterPublish,snapshot:"test-3"};
    assert(!(yield* ask("latex_edit",{...change("after"),snapshot:"test-2"})).isError);
    yield* refused(short);
    close();
    close = yield* openPaper();
    yield* refused(short,{...scope,runtimeModeCeiling:"approval-required"});
    yield* refused(short,{...scope,thread:{...caller,providerSessionId:"other"}});
    const publications = published.length;
    afterPreflight = id => { enabled=false; return id; };
    assert((yield* ask("latex_edit",short)).isError);
    enabled = true;
    afterPreflight = id => id;
    yield* refused(short);
    assert.equal(published.length,publications);
    close();
    close = yield* openPaper({...turn,runtimePolicy:{...turn.runtimePolicy,interactionMode:"plan"}});
    yield* refused(short);
    close();
    const end=beginStudioTurn("thread","codex",turn,()=>Effect.succeed(true));
    setTimeout(end,20);
    assert((yield* ask("latex_search",{query:"wait"})).isError);
  }).pipe(
    Effect.provideService(McpProviderSessions,{read:()=>Effect.sync(()=>session)}),
    Effect.provide(McpServer.McpServer.layer),
  );
  await Effect.runPromise(verify);
  console.log("PASS Studio preflight, Plan, discovery, authenticated MCP edits, turn-bound shorthand, bounded correction, retained checks, duplicate and uncertain outcome guards, read isolation, previews, cancellation and publication authorization.");
} finally {
  pipe.close();
}
