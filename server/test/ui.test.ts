/** Loads the built client in jsdom against a live server. Skipped if `npm run build` hasn't been run. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import WebSocket from "ws";
import { createApp, type App } from "../src/app.js";
import { mulberry32 } from "../src/simulator.js";

describe.skipIf(!existsSync("dist/web/assets"))("web client", () => {
  let app: App; let dom: JSDOM; const errors: string[] = [];
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  beforeAll(async () => {
    app = await createApp({ databaseUrl: "", pgliteDir: "", redisUrl: "", intervalMs: 150, rng: mulberry32(5) });
    await new Promise<void>((r) => app.server.listen(0, r));
    const url = `http://localhost:${(app.server.address() as AddressInfo).port}/`;
    const vc = new VirtualConsole(); vc.on("jsdomError", (e: Error) => errors.push(e.message)); vc.on("error", (...a: unknown[]) => errors.push(a.join(" ")));
    dom = new JSDOM('<div id="root"></div>', { url, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc });
    const w = dom.window as any;
    w.fetch = (p: string, o: object) => fetch(new URL(p, url), o); w.WebSocket = WebSocket; w.scrollTo = () => {};
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; }; w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    const js = readdirSync("dist/web/assets").find((f) => f.endsWith(".js"))!;
    w.eval(`(()=>{${readFileSync(`dist/web/assets/${js}`, "utf8").replaceAll("import.meta", "({env:{}})")}\n})()`);
    await wait(2500);
  });
  afterAll(async () => { dom?.window.close(); await app?.close(); });
  const $ = (s: string) => dom.window.document.querySelector(s) as HTMLElement;
  const type = (el: HTMLElement, v: string) => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(el, v); el.dispatchEvent(new dom.window.Event("input", { bubbles: true })); };

  it("shows a live score that matches the server", async () => {
    expect($(".link").textContent).toMatch(/^Live, \d+ watching/); expect($("#live .feed").children.length).toBeGreaterThan(5);
    const s = app.hub.views.get("demo")!.state; await wait(60);
    expect($(".score").textContent).toBe(`${s.innings.at(-1)!.runs}/${s.innings.at(-1)!.wickets}`); expect($("#card table")).toBeTruthy();
  });
  it("signs up, predicts, chats and asks", async () => {
    $(".buckets button").click(); await wait(50); expect($("dialog").hasAttribute("open")).toBe(true);
    type($("input[name=name]"), "Meera"); type($("input[name=email]"), "meera@t.dev"); type($("input[name=password]"), "secret12");
    ($("dialog form") as HTMLFormElement).requestSubmit(); await wait(500); expect($(".bar").textContent).toContain("Log out Meera");
    $(".buckets button").click(); await wait(400); expect($("#predict").textContent).toMatch(/Locked in|locked because|Over \d+: you said/);
    type($("#chat-in"), "Hello fans"); ($("#chat form") as HTMLFormElement).requestSubmit(); await wait(400); expect($(".chatlog").textContent).toContain("Hello fans");
    type($("#ask-in"), "who is the top scorer?"); ($("#ask form") as HTMLFormElement).requestSubmit(); await wait(400); expect($(".qa").textContent).toMatch(/top scorer|Nobody/);
  });
  it("reconnects by itself without losing a ball", async () => {
    for (const c of app.hub.views.get("demo")!.clients) c.ws.terminate();
    await wait(100); expect($(".link").textContent).toBe("Reconnecting"); await wait(2200); expect($(".link").textContent).toMatch(/^Live/);
    const seqs = JSON.parse(dom.window.localStorage.getItem("kb.match.demo")!).balls.map((b: any) => b.seq); expect(seqs).toEqual(seqs.map((_: number, i: number) => seqs[0] + i));
  });
  it("has no script errors, and every control has a name", () => {
    expect(errors).toEqual([]);
    for (const b of dom.window.document.querySelectorAll("button")) expect((b.getAttribute("aria-label") ?? b.textContent ?? "").trim()).not.toBe("");
    for (const i of dom.window.document.querySelectorAll("input")) expect((i as HTMLInputElement).labels!.length).toBeGreaterThan(0);
  });
});
