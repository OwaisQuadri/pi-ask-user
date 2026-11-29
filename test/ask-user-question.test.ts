import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const extensionPath = fileURLToPath(new URL("../src/index.ts", import.meta.url));

const tuiModule = `
export const Key = { up: "UP", down: "DOWN", enter: "ENTER", space: "SPACE", backspace: "BACKSPACE", escape: "ESC", pageUp: "PAGE_UP", pageDown: "PAGE_DOWN", ctrl: (key) => "CTRL_" + key };
export const getNativeClipboard = () => globalThis.__askClipboard;
export const matchesKey = (data, key) => data === key;
export const truncateToWidth = (text) => text;
export const visibleWidth = (text) => text.length;
export const wrapTextWithAnsi = (text) => [text];
export class Text { constructor(text) { this.text = text; } render() { return this.text.split("\\n"); } invalidate() {} }
export class ScrollView {
	constructor(child) { this.child = child; this.scrollTop = 0; this.max = 0; }
	render(width) { return this.child.render(width); }
	updateLayout(total, height) { this.max = Math.max(0, total - height); this.scrollTop = Math.min(this.scrollTop, this.max); }
	scrollBy(lines) { this.scrollTop = Math.max(0, Math.min(this.max, this.scrollTop + lines)); }
	invalidate() {}
}
export class SelectList {
	constructor(items) { this.items = items; this.index = 0; }
	render() { return this.items.map((item, index) => (index === this.index ? "→ " : "  ") + item.label); }
	handleInput(key) {
		if (key === "DOWN") this.index = (this.index + 1) % this.items.length;
		if (key === "UP") this.index = (this.index + this.items.length - 1) % this.items.length;
		if (key === "ENTER") this.onSelect?.(this.items[this.index]);
		if (key === "ESC") this.onCancel?.();
	}
	invalidate() {}
}
export class Editor {
	constructor() { this.text = ""; this.onSubmit = undefined; }
	setText(text) { this.text = text; }
	getText() { return this.text; }
	insertTextAtCursor(text) { this.text += text; globalThis.__askLastInsertion = text; }
	handleInput(data) {
		if (data === "ENTER") { this.onSubmit?.(this.text); return; }
		if (data === "SHIFT_ENTER") { this.text += "\\n"; return; }
		if (data === "BACKSPACE") { this.text = this.text.slice(0, -1); return; }
		this.text += data;
	}
	render() { return []; }
}
`;

const typeboxModule = `
export const Type = {
	Object: (value) => value,
	String: (value) => value,
	Optional: (value) => value,
	Array: (value) => value,
	Boolean: (value) => value,
	Union: (value) => value,
	Literal: (value) => value,
};
`;

async function writeModule(root: string, name: string, source: string): Promise<void> {
	const directory = join(root, "node_modules", ...name.split("/"));
	await mkdir(directory, { recursive: true });
	await writeFile(join(directory, "package.json"), '{"type":"module","exports":"./index.js"}');
	await writeFile(join(directory, "index.js"), source);
}

async function loadPicker(mode = "rpc", isAutoRendered = true, rows = 24) {
	const root = await mkdtemp(join(tmpdir(), "ask-user-question-"));
	await writeFile(join(root, "ask-user-question.ts"), await readFile(extensionPath));
	await writeFile(join(root, "autonomous.ts"), await readFile(new URL("../src/autonomous.ts", import.meta.url)));
	await writeFile(join(root, "approval.ts"), await readFile(new URL("../src/approval.ts", import.meta.url)));
	await writeModule(root, "@earendil-works/pi-tui", tuiModule);
	await writeModule(root, "typebox", typeboxModule);
	await writeModule(root, "@earendil-works/pi-coding-agent", "");

	const eventHandlers = new Map<string, Array<(payload: unknown) => void>>();
	const lifecycleHandlers = new Map<string, (event: unknown, context: unknown) => void>();
	const emitted: Array<{ channel: string; payload: unknown }> = [];
	let tool: any;
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	let component: any;
	let customCallCount = 0;
	const editorCalls: Array<{ title: string; prefill: string | undefined }> = [];
	let resolveEditor: ((value: string | undefined) => void) | undefined;
	const confirmCalls: Array<{ title: string; message: string }> = [];
	let resolveConfirm: ((isApproved: boolean) => void) | undefined;
	const notices: string[] = [];
	const statuses = new Map<string, string | undefined>();
	const selections: Array<{ title: string; options: string[] }> = [];
	let resolveSelection: ((choice: string | undefined) => void) | undefined;
	const sentMessages: any[] = [];
	const credentialCatalog = { credentials: [] as Array<{ name: string; isGranted: boolean }> };
	const branch: any[] = [];
	const terminal = { rows };
	const theme = {
		fg(_name: string, text: string) {
			return text;
		},
		bold(text: string) {
			return text;
		},
	};
	const ctx = {
		hasUI: true,
		mode,
		cwd: root,
		signal: undefined as AbortSignal | undefined,
		hasPendingMessages: () => false,
		isIdle: () => true,
		tools: [{ name: "cred_list" }],
		executeTool: async () => ({ result: { details: credentialCatalog }, isError: false }),
		sessionManager: { getSessionId: () => "session-1", getBranch: () => branch },
		ui: {
			setStatus(key: string, value: string | undefined) { statuses.set(key, value); },
			select(title: string, options: string[]) {
				selections.push({ title, options });
				return new Promise<string | undefined>((resolve) => { resolveSelection = resolve; });
			},
			confirm(title: string, message: string) {
				confirmCalls.push({ title, message });
				return new Promise<boolean>((resolve) => { resolveConfirm = resolve; });
			},
			notify(message: string) {
				notices.push(message);
			},
			custom(factory: any) {
				customCallCount++;
				return new Promise((resolve) => {
					component = factory({ requestRender() {}, terminal }, theme, {}, resolve);
					if (isAutoRendered && component.render(80)[0] === "Approve autonomous work") {
						const pages: string[] = [];
						for (let page = 0; page < 8; page++) {
							const lines = component.render(80);
							assert.ok(lines.length <= 17);
							assert.match(lines.join("\n"), /Approve and start/);
							pages.push(lines.join("\n"));
							component.handleInput("PAGE_DOWN");
						}
						for (let page = 0; page < 8; page++) component.handleInput("PAGE_UP");
						selections.push({ title: pages.join("\n"), options: ["Cancel", "Edit scope", "Approve and start"] });
						resolveSelection = (choice) => {
							if (choice === undefined) { component.handleInput("ESC"); return; }
							for (let index = 0; index < ["Cancel", "Edit scope", "Approve and start"].indexOf(choice); index++) component.handleInput("DOWN");
							component.handleInput("ENTER");
						};
					}
				});
			},
			editor(title: string, prefill?: string) {
				editorCalls.push({ title, prefill });
				return new Promise<string | undefined>((resolve) => {
					resolveEditor = resolve;
				});
			},
		},
	};
	const api = {
		sendMessage: (message: any, options: any) => sentMessages.push({ message, options }),
		getAllTools: () => [...tools.values()],
		appendEntry: (customType: string, data: unknown) => branch.push({ type: "custom", customType, data }),
		registerTool(value: any) {
			tools.set(value.name, value);
			if (value.name === "ask_user_question") tool = value;
		},
		registerCommand(name: string, value: any) {
			commands.set(name, value);
		},
		on(event: string, handler: (event: unknown, context: unknown) => void) {
			lifecycleHandlers.set(event, handler);
		},
		events: {
			on(channel: string, handler: (payload: unknown) => void) {
				const handlers = eventHandlers.get(channel) ?? [];
				eventHandlers.set(channel, [...handlers, handler]);
				return () => eventHandlers.set(channel, (eventHandlers.get(channel) ?? []).filter((item) => item !== handler));
			},
			emit(channel: string, payload: unknown) {
				emitted.push({ channel, payload });
				for (const handler of eventHandlers.get(channel) ?? []) handler(payload);
			},
		},
	};
	const module = await import(`${pathToFileURL(join(root, "ask-user-question.ts")).href}?${Date.now()}-${Math.random()}`);
	module.default(api);
	lifecycleHandlers.get("session_start")?.({}, ctx);
	return {
		tool,
		tools,
		commands,
		confirmCalls,
		statuses, selections, sentMessages, credentialCatalog,
		resolveSelection: (choice: string | undefined) => resolveSelection?.(choice),
		resolveConfirm: (isApproved: boolean) => resolveConfirm?.(isApproved),
		ctx,
		terminal,
		api,
		emitted,
		lifecycleHandlers,
		branch,
		notices,
		component: () => component,
		customCallCount: () => customCallCount,
		editorCalls,
		resolveEditor: (value: string | undefined) => resolveEditor?.(value),
		dispose: async () => {
			await rm(root, { recursive: true, force: true });
		},
	};
}

function createTrackedAbortSignal() {
	let isAborted = false;
	const listeners = new Set<() => void>();
	return {
		signal: {
			get aborted() {
				return isAborted;
			},
			addEventListener(_type: string, listener: () => void) {
				listeners.add(listener);
			},
			removeEventListener(_type: string, listener: () => void) {
				listeners.delete(listener);
			},
		} as AbortSignal,
		abort() {
			isAborted = true;
			for (const listener of listeners) listener();
		},
		listenerCount() {
			return listeners.size;
		},
	};
}

async function waitForComponent(getComponent: () => any): Promise<any> {
	for (let attempt = 0; attempt < 20; attempt++) {
		const component = getComponent();
		if (component !== undefined) {
			return component;
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	throw new Error("picker did not open");
}

test("tools that wait for the user declare model-only exposure", async () => {
	const picker = await loadPicker();
	try {
		assert.equal(picker.tools.get("ask_user_question")?.exposure, "model-only");
		assert.equal(picker.tools.get("autonomous_mode")?.exposure, "model-only");
	} finally {
		await picker.dispose();
	}
});

test("Ctrl+V pastes clipboard text into the free-text answer", async () => {
	const picker = await loadPicker("tui");
	(globalThis as any).__askClipboard = {
		getImage: async () => null,
		getText: async () => "pasted text",
	};
	try {
		const pending = picker.tool.execute("paste-text", { question: "What?" }, undefined, undefined, picker.ctx);
		const component = await waitForComponent(picker.component);
		component.handleInput("CTRL_v");
		await new Promise((resolve) => setTimeout(resolve, 0));
		component.handleInput("ENTER");
		assert.equal((await pending).details.answers[0].value, "pasted text");
	} finally {
		delete (globalThis as any).__askClipboard;
		await picker.dispose();
	}
});

test("Ctrl+V pastes an image path into a multi-select Other answer", async () => {
	const picker = await loadPicker("tui");
	const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
	delete (globalThis as any).__askLastInsertion;
	(globalThis as any).__askClipboard = { getImage: async () => bytes, getText: async () => "unused" };
	let imagePath: string | undefined;
	try {
		const pending = picker.tool.execute("paste-image", {
			question: "Choose", options: [{ label: "First" }, { label: "Second" }], multiSelect: true,
		}, undefined, undefined, picker.ctx);
		const component = await waitForComponent(picker.component);
		component.handleInput("DOWN");
		component.handleInput("DOWN");
		component.handleInput("ENTER");
		component.handleInput("CTRL_v");
		for (let attempt = 0; attempt < 50 && !(globalThis as any).__askLastInsertion; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 2));
		}
		assert.match((globalThis as any).__askLastInsertion, /pi-clipboard-.*\.png$/);
		component.handleInput("ENTER");
		component.handleInput("DOWN");
		component.handleInput("ENTER");
		const settled = await pending;
		imagePath = settled.details.answers[0].value;
		assert.match(imagePath!, /pi-clipboard-.*\.png$/);
		assert.deepEqual(await readFile(imagePath!), bytes);
	} finally {
		delete (globalThis as any).__askClipboard;
		delete (globalThis as any).__askLastInsertion;
		if (imagePath) await rm(imagePath, { force: true });
		await picker.dispose();
	}
});

test("Ctrl+V pastes text into a single-select Other answer", async () => {
	const picker = await loadPicker("tui");
	(globalThis as any).__askClipboard = { getImage: async () => null, getText: async () => "custom answer" };
	try {
		const pending = picker.tool.execute("paste-other", {
			question: "Choose", options: [{ label: "First" }, { label: "Second" }],
		}, undefined, undefined, picker.ctx);
		const component = await waitForComponent(picker.component);
		component.handleInput("DOWN");
		component.handleInput("DOWN");
		component.handleInput("ENTER");
		component.handleInput("CTRL_v");
		await new Promise((resolve) => setTimeout(resolve, 0));
		component.handleInput("ENTER");
		assert.equal((await pending).details.answers[0].value, "custom answer");
	} finally {
		delete (globalThis as any).__askClipboard;
		await picker.dispose();
	}
});

test("a cancelled question ignores a late clipboard read", async () => {
	const picker = await loadPicker("tui");
	let resolveImage: ((value: Uint8Array | null) => void) | undefined;
	(globalThis as any).__askClipboard = {
		getImage: () => new Promise((resolve) => { resolveImage = resolve; }),
		getText: async () => "late paste",
	};
	try {
		const pending = picker.tool.execute("late-paste", { question: "What?" }, undefined, undefined, picker.ctx);
		const component = await waitForComponent(picker.component);
		component.handleInput("CTRL_v");
		component.handleInput("ESC");
		resolveImage?.(null);
		assert.equal((await pending).details.status, "cancelled");
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.notEqual((globalThis as any).__askLastInsertion, "late paste");
	} finally {
		delete (globalThis as any).__askClipboard;
		await picker.dispose();
	}
});

test("submits multiline free-text questions and rejects a supplied single option", async () => {
	const picker = await loadPicker("tui");
	try {
		const textResult = picker.tool.execute("text", { question: "What?", options: [] }, undefined, undefined, picker.ctx);
		const component = await waitForComponent(picker.component);
		component.handleInput("first line");
		component.handleInput("SHIFT_ENTER");
		component.handleInput("second line");
		component.handleInput("ENTER");
		const settled = await textResult;
		assert.equal(settled.details.mode, "text");
		assert.equal(settled.details.answers[0].value, "first line\nsecond line");

		const invalid = await picker.tool.execute(
			"invalid",
			{ question: "Choose", options: [{ label: "Only" }] },
			undefined,
			undefined,
			picker.ctx,
		);
		assert.equal(invalid.details.status, "invalid");
		assert.match(invalid.content[0].text, /at least two non-blank options/);
	} finally {
		await picker.dispose();
	}
});

test("uses the supported editor for direct RPC free-text questions", async () => {
	const picker = await loadPicker("rpc");
	try {
		const result = picker.tool.execute("rpc-text", { question: "What?", details: "Add context" }, undefined, undefined, picker.ctx);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(picker.editorCalls.length, 1);
		assert.equal(picker.editorCalls[0]?.title, "What?\n\nAdd context");
		assert.equal(picker.editorCalls[0]?.prefill, "");
		assert.equal(picker.customCallCount(), 0);
		picker.resolveEditor("first line\nsecond line");
		const settled = await result;
		assert.equal(settled.details.answers[0].value, "first line\nsecond line");
	} finally {
		await picker.dispose();
	}
});

test("keeps single-select option answers", async () => {
	const picker = await loadPicker("tui");
	try {
		const result = picker.tool.execute(
			"single",
			{ question: "Choose", options: [{ label: "First" }, { label: "Second" }] },
			undefined,
			undefined,
			picker.ctx,
		);
		const component = await waitForComponent(picker.component);
		component.handleInput("ENTER");
		const settled = await result;
		assert.deepEqual(settled.details.answers, [{ type: "option", label: "First", value: "First", index: 1 }]);
	} finally {
		await picker.dispose();
	}
});

test("an answered question keeps its result without extra notices", async () => {
	const picker = await loadPicker("tui");
	try {
		const result = picker.tool.execute(
			"capture",
			{ question: "Which shell?", options: [{ label: "zsh" }, { label: "bash" }] },
			undefined,
			undefined,
			picker.ctx,
		);
		const component = await waitForComponent(picker.component);
		component.handleInput("ENTER");
		const settled = await result;
		assert.equal(settled.content[0].text, "User selected: 1. zsh");
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.deepEqual(picker.notices, []);
	} finally {
		await picker.dispose();
	}
});

test("selects the final item from an unbounded option list", async () => {
	const picker = await loadPicker("tui");
	try {
		const result = picker.tool.execute(
			"many",
			{
				question: "Choose",
				multiSelect: true,
				options: Array.from({ length: 100 }, (_, index) => ({ label: `Option ${index + 1}` })),
			},
			undefined,
			undefined,
			picker.ctx,
		);
		const component = await waitForComponent(picker.component);
		for (let index = 0; index < 99; index++) {
			component.handleInput("DOWN");
		}
		component.handleInput("SPACE");
		component.handleInput("DOWN");
		component.handleInput("DOWN");
		component.handleInput("ENTER");

		const settled = await result;
		assert.deepEqual(settled.details.answers, [{ type: "option", label: "Option 100", value: "Option 100", index: 100 }]);
	} finally {
		await picker.dispose();
	}
});

test("edits and removes an individual Other answer", async () => {
	const picker = await loadPicker("tui");
	try {
		const result = picker.tool.execute(
			"other",
			{ question: "Choose", multiSelect: true, options: [{ label: "One" }, { label: "Two" }] },
			undefined,
			undefined,
			picker.ctx,
		);
		const component = await waitForComponent(picker.component);
		component.handleInput("DOWN");
		component.handleInput("DOWN");
		component.handleInput("ENTER");
		component.handleInput("First answer");
		component.handleInput("ENTER");
		component.handleInput("ENTER");
		component.handleInput("Second answer");
		component.handleInput("ENTER");
		component.handleInput("UP");
		component.handleInput("ENTER");
		for (let index = 0; index < "Second answer".length; index++) {
			component.handleInput("BACKSPACE");
		}
		component.handleInput("Updated second answer");
		component.handleInput("ENTER");

		let lines = component.render(120).join("\n");
		assert.match(lines, /> \[x\] Other: Updated second answer/);
		assert.match(lines, /\[x\] Other: First answer/);

		component.handleInput("SPACE");
		lines = component.render(120).join("\n");
		assert.doesNotMatch(lines, /Updated second answer/);
		assert.match(lines, /\[x\] Other: First answer/);

		component.handleInput("DOWN");
		component.handleInput("ENTER");
		const settled = await result;
		assert.deepEqual(settled.details.answers, [
			{ type: "other", label: "First answer", value: "First answer" },
		]);
	} finally {
		await picker.dispose();
	}
});

test("adds a second Other answer from the final Add Other row", async () => {
	const picker = await loadPicker("tui");
	try {
		const result = picker.tool.execute(
			"other",
			{ question: "Choose", multiSelect: true, options: [{ label: "One" }, { label: "Two" }] },
			undefined,
			undefined,
			picker.ctx,
		);
		const component = await waitForComponent(picker.component);
		component.handleInput("DOWN");
		component.handleInput("DOWN");
		component.handleInput("ENTER");
		component.handleInput("First answer");
		component.handleInput("ENTER");
		component.handleInput("ENTER");
		component.handleInput("Second answer");
		component.handleInput("ENTER");
		component.handleInput("ENTER");
		component.handleInput("first answer");
		component.handleInput("ENTER");

		const lines = component.render(120).join("\n");
		assert.equal((lines.match(/\[ \] Add Other/g) ?? []).length, 1);
		assert.match(lines, /\[x\] Other: First answer/);
		assert.match(lines, /\[x\] Other: Second answer/);
		assert.doesNotMatch(lines, /custom answers/);

		component.handleInput("DOWN");
		component.handleInput("ENTER");
		const settled = await result;
		assert.deepEqual(settled.details.answers, [
			{ type: "other", label: "First answer", value: "First answer" },
			{ type: "other", label: "Second answer", value: "Second answer" },
		]);
	} finally {
		await picker.dispose();
	}
});

test("reports Herdr blocked until picker cancellation", async () => {
	const picker = await loadPicker("tui");
	try {
		const result = picker.tool.execute(
			"cancel",
			{ question: "Choose", options: [{ label: "One" }, { label: "Two" }] },
			undefined,
			undefined,
			picker.ctx,
		);
		const component = await waitForComponent(picker.component);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked"), [
			{ channel: "herdr:blocked", payload: { active: true, label: "Choose" } },
		]);
		component.handleInput("ESC");
		const settled = await result;
		assert.equal(settled.details.status, "cancelled");
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked"), [
			{ channel: "herdr:blocked", payload: { active: true, label: "Choose" } },
			{ channel: "herdr:blocked", payload: { active: false } },
		]);
	} finally {
		await picker.dispose();
	}
});

test("bounds RPC requests after the interactive session shuts down", async () => {
	const picker = await loadPicker("tui");
	try {
		picker.lifecycleHandlers.get("session_shutdown")?.({}, { ...picker.ctx });
		const pingReplies: unknown[] = [];
		picker.api.events.on("ask-user-question:rpc:ping:reply:ping-0", (payload: unknown) => pingReplies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ping", { requestId: "ping-0" });
		assert.deepEqual(pingReplies, [{ success: false, error: "No active interactive session" }]);

		const askReplies: any[] = [];
		picker.api.events.on("ask-user-question:rpc:ask:reply:ask-0", (payload: unknown) => askReplies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ask", { requestId: "ask-0", params: { question: "What?" } });
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(askReplies[0]?.success, false);
		assert.match(askReplies[0]?.error, /No active interactive session/);
	} finally {
		await picker.dispose();
	}
});

test("does not let child extension instances answer root RPC pings", async () => {
	const picker = await loadPicker("rpc");
	try {
		const pingReplies: unknown[] = [];
		picker.api.events.on("ask-user-question:rpc:ping:reply:child-ping", (payload: unknown) => pingReplies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ping", { requestId: "child-ping" });
		assert.deepEqual(pingReplies, []);
	} finally {
		await picker.dispose();
	}
});

test("rejects malformed RPC question parameters", async () => {
	const picker = await loadPicker("tui");
	try {
		const replies: any[] = [];
		picker.api.events.on("ask-user-question:rpc:ask:reply:bad-1", (payload: unknown) => replies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ask", { requestId: "bad-1", params: { question: "  " } });
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(replies[0]?.success, false);
		assert.match(replies[0]?.error, /Invalid ask_user_question parameters/);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked"), []);
	} finally {
		await picker.dispose();
	}
});

test("rejects an RPC request with a non-AbortSignal signal", async () => {
	const picker = await loadPicker("tui");
	try {
		const replies: any[] = [];
		picker.api.events.on("ask-user-question:rpc:ask:reply:bad-signal", (payload: unknown) => replies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ask", {
			requestId: "bad-signal",
			params: { question: "What?" },
			signal: {},
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(replies[0]?.success, false);
		assert.match(replies[0]?.error, /Invalid ask_user_question abort signal/);
	} finally {
		await picker.dispose();
	}
});

test("aborts custom dialogs and balances Herdr blocked", async () => {
	for (const params of [
		{ question: "What?" },
		{ question: "Choose", options: [{ label: "One" }, { label: "Two" }] },
		{ question: "Choose", multiSelect: true, options: [{ label: "One" }, { label: "Two" }] },
	]) {
		const picker = await loadPicker("tui");
		try {
			const controller = createTrackedAbortSignal();
			const result = picker.tool.execute(
				"abort-picker",
				params,
				controller.signal,
				undefined,
				picker.ctx,
			);
			await waitForComponent(picker.component);
			controller.abort();
			const settled = await result;
			assert.equal(controller.listenerCount(), 0);
			assert.equal(settled.details.status, "cancelled");
			assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked"), [
				{ channel: "herdr:blocked", payload: { active: true, label: params.question } },
				{ channel: "herdr:blocked", payload: { active: false } },
			]);
		} finally {
			await picker.dispose();
		}
	}
});

test("disposing choice pickers cancels, removes listeners, and releases the shared UI lock", async () => {
	for (const params of [
		{ question: "Choose", options: [{ label: "One" }, { label: "Two" }] },
		{ question: "Choose", multiSelect: true, options: [{ label: "One" }, { label: "Two" }] },
	]) {
		const picker = await loadPicker("tui");
		try {
			const controller = createTrackedAbortSignal();
			const result = picker.tool.execute("dispose-picker", params, controller.signal, undefined, picker.ctx);
			const component = await waitForComponent(picker.component);
			component.dispose();
			const settled = await result;
			assert.equal(controller.listenerCount(), 0);
			assert.equal(settled.details.status, "cancelled");

			const nextResult = picker.tool.execute("next-picker", params, undefined, undefined, picker.ctx);
			let nextComponent: any;
			for (let attempt = 0; attempt < 20; attempt++) {
				nextComponent = picker.component();
				if (nextComponent !== component) break;
				await new Promise((resolve) => setTimeout(resolve, 0));
			}
			assert.notEqual(nextComponent, component);
			nextComponent.handleInput("ESC");
			await nextResult;
			assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked"), [
				{ channel: "herdr:blocked", payload: { active: true, label: "Choose" } },
				{ channel: "herdr:blocked", payload: { active: false } },
				{ channel: "herdr:blocked", payload: { active: true, label: "Choose" } },
				{ channel: "herdr:blocked", payload: { active: false } },
			]);
		} finally {
			await picker.dispose();
		}
	}
});

test("does not emit blocked when the tool cannot open a question", async () => {
	const picker = await loadPicker();
	try {
		picker.ctx.hasUI = false;
		const unavailable = await picker.tool.execute("headless", { question: "What?" }, undefined, undefined, picker.ctx);
		assert.equal(unavailable.details.status, "unavailable");
		const controller = new AbortController();
		controller.abort();
		picker.ctx.hasUI = true;
		const cancelled = await picker.tool.execute("aborted", { question: "What?" }, controller.signal, undefined, picker.ctx);
		assert.equal(cancelled.details.status, "cancelled");
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked"), []);
	} finally {
		await picker.dispose();
	}
});

test("serializes concurrent RPC prompts and balances each Herdr span", async () => {
	const picker = await loadPicker("tui");
	try {
		picker.api.events.emit("ask-user-question:rpc:ask", { requestId: "ask-a", params: { question: "First?" } });
		picker.api.events.emit("ask-user-question:rpc:ask", { requestId: "ask-b", params: { question: "Second?" } });
		const firstComponent = await waitForComponent(picker.component);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked"), [
			{ channel: "herdr:blocked", payload: { active: true, label: "First?" } },
		]);

		firstComponent.handleInput("first");
		firstComponent.handleInput("ENTER");
		let secondComponent: any;
		for (let attempt = 0; attempt < 20; attempt++) {
			secondComponent = picker.component();
			if (secondComponent !== firstComponent) break;
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		assert.notEqual(secondComponent, firstComponent);
		secondComponent.handleInput("second");
		secondComponent.handleInput("ENTER");
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked"), [
			{ channel: "herdr:blocked", payload: { active: true, label: "First?" } },
			{ channel: "herdr:blocked", payload: { active: false } },
			{ channel: "herdr:blocked", payload: { active: true, label: "Second?" } },
			{ channel: "herdr:blocked", payload: { active: false } },
		]);
	} finally {
		await picker.dispose();
	}
});

test("does not open a queued RPC prompt after the root session shuts down", async () => {
	const picker = await loadPicker("tui");
	try {
		const replies: any[] = [];
		picker.api.events.on("ask-user-question:rpc:ask:reply:queued", (payload: unknown) => replies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ask", { requestId: "first", params: { question: "First?" } });
		picker.api.events.emit("ask-user-question:rpc:ask", { requestId: "queued", params: { question: "Queued?" } });
		const firstComponent = await waitForComponent(picker.component);

		picker.lifecycleHandlers.get("session_shutdown")?.({}, { ...picker.ctx });
		firstComponent.handleInput("first answer");
		firstComponent.handleInput("ENTER");
		for (let attempt = 0; attempt < 20 && replies.length === 0; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
		}

		assert.equal(replies[0]?.success, true);
		assert.equal(replies[0]?.data.details.status, "unavailable");
		assert.equal(picker.customCallCount(), 1);
		assert.equal(picker.component(), firstComponent);
	} finally {
		await picker.dispose();
	}
});

test("question arbitration announces pending work and releases it after cancellation", async () => {
	const picker = await loadPicker("tui");
	try {
		const pending = picker.tool.execute("question-lock", { question: "What?" }, undefined, undefined, picker.ctx);
		const component = await waitForComponent(picker.component);
		assert.equal((globalThis as any).__piSharedUiLock.questionCount, 1);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "ask-user-question:activity"), [{ channel: "ask-user-question:activity", payload: { isPending: true } }]);
		component.handleInput("ESC");
		await pending;
		assert.equal((globalThis as any).__piSharedUiLock.questionCount, 0);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "ask-user-question:activity").at(-1), { channel: "ask-user-question:activity", payload: { isPending: false } });
	} finally {
		await picker.dispose();
	}
});

test("serves the same question result over the in-process RPC", async () => {
	const picker = await loadPicker("tui");
	try {
		const pingReplies: unknown[] = [];
		picker.api.events.on("ask-user-question:rpc:ping:reply:ping-1", (payload: unknown) => pingReplies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ping", { requestId: "ping-1" });
		assert.deepEqual(pingReplies, [{ success: true, data: { version: 1 } }]);

		const replies: unknown[] = [];
		picker.api.events.on("ask-user-question:rpc:ask:reply:ask-1", (payload: unknown) => replies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ask", {
			requestId: "ask-1",
			params: { question: "What?" },
		});
		const component = await waitForComponent(picker.component);
		component.handleInput("free text");
		component.handleInput("ENTER");
		for (let attempt = 0; attempt < 20 && replies.length === 0; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		assert.equal((replies[0] as any).success, true);
		assert.equal((replies[0] as any).data.details.answers[0].value, "free text");
	} finally {
		await picker.dispose();
	}
});

test("a secure question returns a handle, never the value, and redacts the value from later tool results", async () => {
	const picker = await loadPicker("tui");
	try {
		const pending = picker.tool.execute("secret", { question: "OpenRouter key?", secure: true }, undefined, undefined, picker.ctx);
		const component = await waitForComponent(picker.component);
		component.handleInput("sk-or-v1-0123456789abcdef");
		component.handleInput("CTRL_t");
		assert.ok(component.render(80).some((line: string) => line.includes("•".repeat(25))));
		component.handleInput("ENTER");
		const settled = await pending;
		const serialized = JSON.stringify(settled);
		assert.ok(!serialized.includes("sk-or-v1-0123456789abcdef"));
		const handle = settled.details.answers[0].value;
		assert.match(handle, /^\{\{secret:[0-9a-f]{8}\}\}$/);
		assert.deepEqual(picker.emitted.find((event) => event.channel === "ask-user-question:secret")?.payload, { handle, value: "sk-or-v1-0123456789abcdef" });
		const toolResult = picker.lifecycleHandlers.get("tool_result") as any;
		const redacted = toolResult({
			content: [{ type: "text", text: "echo sk-or-v1-0123456789abcdef" }],
			structuredContent: { output: "sk-or-v1-0123456789abcdef\\" },
			details: { stdout: "sk-or-v1-0123456789abcdef" },
		});
		assert.equal(redacted.content[0].text, `echo ${handle}`);
		assert.deepEqual(redacted.structuredContent, { output: `${handle}\\` });
		assert.deepEqual(redacted.details, { stdout: handle });
		assert.equal(toolResult({ content: [{ type: "text", text: "clean" }], structuredContent: { ok: true } }), undefined);
		const context = (picker.lifecycleHandlers.get("context") as any)({ messages: [{ role: "user", content: "key sk-or-v1-0123456789abcdef" }] });
		assert.deepEqual(context.messages, [{ role: "user", content: `key ${handle}` }]);
		const invalid = await picker.tool.execute("secret-options", { question: "Key?", secure: true, options: [{ label: "A" }, { label: "B" }] }, undefined, undefined, picker.ctx);
		assert.equal(invalid.details.status, "invalid");
	} finally {
		await picker.dispose();
	}
});

function autonomousScope() {
	return {
		taskId: "picker-task", scope: "Update the picker", protectedActions: [],
		principleSources: ["ask-user-question.ts"], expiresAt: new Date(Date.now() + 60_000).toISOString(),
		preparation: { decisions: ["Update the picker only"], credentials: [] as string[], accessChecks: ["No external access required"] },
	};
}

async function prepareMode(picker: Awaited<ReturnType<typeof loadPicker>>) {
	await picker.tools.get("autonomous_mode").execute("prepare", { action: "prepare" }, undefined, undefined, picker.ctx);
	const previous = picker.component();
	const pending = picker.tool.execute("grill", { question: "What outcome and limits should this task have?" }, undefined, undefined, picker.ctx);
	const component = await waitForComponent(() => picker.component() !== previous ? picker.component() : undefined);
	component.handleInput("Update the picker only; no external access.");
	component.handleInput("ENTER");
	assert.equal((await pending).details.provenance, "interactive-user");
}

async function approveMode(picker: Awaited<ReturnType<typeof loadPicker>>, scope = autonomousScope()) {
	await prepareMode(picker);
	const count = picker.selections.length;
	const pending = picker.tools.get("autonomous_mode").execute("enable", { action: "on", scope }, undefined, undefined, picker.ctx);
	await waitForComponent(() => picker.selections.length > count ? true : undefined);
	assert.match(picker.selections.at(-1)!.title, /not execution authorization/);
	picker.resolveSelection("Approve and start");
	return pending;
}

test("repeated preparation retains human answers and distinguishes approval from execution access", async () => {
	const picker = await loadPicker("tui");
	try {
		const mode = picker.tools.get("autonomous_mode");
		const off = await mode.execute("status", { action: "status" }, undefined, undefined, picker.ctx);
		assert.match(off.content[0].text, /Phase: off\. Autonomous approval: not active/);
		await prepareMode(picker);
		for (const action of ["prepare", "status"]) {
			const result = await mode.execute(action, { action }, undefined, undefined, picker.ctx);
			assert.match(result.content[0].text, /Phase: preparation\. Autonomous approval: not active/);
			assert.match(result.content[0].text, /enabling autonomy does not repair another guard/);
			assert.equal(result.details.isPreparing, true);
		}
		await picker.commands.get("autonomous").handler("on", picker.ctx);
		assert.match(picker.sentMessages.at(-1).message.content, /Preparation is already active/);
		const pending = mode.execute("start", { action: "on", scope: autonomousScope() }, undefined, undefined, picker.ctx);
		await waitForComponent(() => picker.selections[0]);
		picker.resolveSelection("Approve and start");
		const approved = await pending;
		assert.equal(approved.details.isActive, true);
		assert.match(approved.content[0].text, /Phase: active\. Autonomous approval: active/);
		assert.match(approved.content[0].text, /Execution access: unchanged/);
	} finally { await picker.dispose(); }
});

test("starting without interview answers reports the current phase without resetting preparation", async () => {
	const picker = await loadPicker("tui");
	try {
		const mode = picker.tools.get("autonomous_mode");
		await mode.execute("prepare", { action: "prepare" }, undefined, undefined, picker.ctx);
		const result = await mode.execute("start", { action: "on", scope: autonomousScope() }, undefined, undefined, picker.ctx);
		assert.match(result.content[0].text, /Preparation is already active, but no completed human interview answer/);
		assert.match(result.content[0].text, /Next actor: agent/);
		assert.equal(result.details.isPreparing, true);
		assert.equal(result.details.isActive, false);
		assert.equal(picker.selections.length, 0);
	} finally { await picker.dispose(); }
});

test("autonomous enablement and widening require human confirmation, not proposed approval text", async () => {
	const picker = await loadPicker("tui");
	try {
		const scope = autonomousScope();
		const mode = picker.tools.get("autonomous_mode");
		const unprepared = await mode.execute("enable", { action: "on", scope: { ...scope, isApproved: true } }, undefined, undefined, picker.ctx);
		assert.equal(unprepared.details.isActive, false);
		assert.equal(unprepared.details.isPreparing, true);
		assert.equal(picker.selections.length, 0);
		await prepareMode(picker);
		const pending = mode.execute("enable", { action: "on", scope }, undefined, undefined, picker.ctx);
		await waitForComponent(() => picker.selections[0]);
		assert.deepEqual(picker.selections[0].options, ["Cancel", "Edit scope", "Approve and start"]);
		picker.resolveSelection("Cancel");
		assert.equal((await pending).details.isActive, false);
		assert.equal(picker.editorCalls.length, 0);
		const approved = await approveMode(picker, scope);
		assert.equal(approved.details.approval.provenance, "interactive-user");
		assert.equal(approved.details.approval.expiresOn, "task_complete");
		const wider = { ...scope, scope: "Update everything" };
		const widening = await mode.execute("widen", { action: "on", scope: wider }, undefined, undefined, picker.ctx);
		assert.equal(widening.details.isActive, true);
		assert.equal(widening.details.isPreparing, false);
		assert.equal(widening.details.approval.approvalId, approved.details.approval.approvalId);
		for (const action of ["off", "prepare"]) {
			const refused = await mode.execute("refused", { action }, undefined, undefined, picker.ctx);
			assert.equal(refused.details.approval.approvalId, approved.details.approval.approvalId);
		}
		assert.match(picker.statuses.get("autonomous")!, /Running/);
	} finally { await picker.dispose(); }
});

test("active autonomy answers every question without a dialog and defers human-only questions", async () => {
	const picker = await loadPicker("tui");
	try {
		const scope = autonomousScope();
		const approved = await approveMode(picker, scope);
		const policy = { taskId: scope.taskId, scope: scope.scope, kind: "routine", isReversible: true };
		const initialCount = picker.customCallCount();
		const result = await picker.tool.execute("routine", {
			question: "Choose an implementation?", policy, options: [{ label: "A" }, { label: "B" }],
		}, undefined, undefined, picker.ctx);
		assert.equal(result.details.status, "policy-guidance");
		assert.equal(result.details.provenance, "automatic-policy-guidance");
		assert.equal(result.details.approvalId, approved.details.approval.approvalId);
		assert.deepEqual(result.details.answers, []);
		assert.equal(picker.customCallCount(), initialCount);
		assert.match(picker.tool.renderResult(result, {}, { fg: (_name: string, text: string) => text }).text, /AI auto-reply/);
		const missing = await picker.tool.execute("missing", { question: "Unclassified?" }, undefined, undefined, picker.ctx);
		assert.equal(missing.isError, true);
		assert.deepEqual(missing.details.answers, []);
		assert.match(missing.content[0].text, /AI ROUTING ERROR/);
		assert.equal(picker.customCallCount(), initialCount);
		for (const params of [
			{ question: "Information only you hold?", policy: { ...policy, kind: "information" } },
			{ question: "Extend the budget?", policy: { ...policy, kind: "approval" } },
			{ question: "Secret?", policy, secure: true },
		]) {
			const deferred = await picker.tool.execute("deferred", params, undefined, undefined, picker.ctx);
			assert.equal(deferred.details.status, "deferred");
			assert.equal(deferred.details.provenance, "automatic-policy-guidance");
			assert.deepEqual(deferred.details.answers, []);
			assert.match(deferred.content[0].text, /DEFERRED TO USER/);
		}
		assert.equal(picker.customCallCount(), initialCount);
		assert.match(picker.statuses.get("autonomous")!, /3 deferred/);
		assert.match((await picker.tools.get("autonomous_mode").execute("status", { action: "status" }, undefined, undefined, picker.ctx)).content[0].text,
			/Deferred questions:\n  • Information only you hold\?\n  • Extend the budget\?\n  • Secret\?/);
		const oldComponent = picker.component();
		const replies: any[] = [];
		picker.api.events.on("ask-user-question:rpc:ask:reply:child", (payload) => replies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ask", { requestId: "child", params: { question: "Child?", policy } });
		await waitForComponent(() => replies[0]);
		assert.equal(picker.component(), oldComponent);
		assert.equal(replies[0].data.isError, true);
		assert.equal(replies[0].data.details.provenance, "automatic-policy-guidance");
		assert.equal(replies[0].data.details.approvalId, undefined);
		assert.match(replies[0].data.content[0].text, /supervising agent/);
		for (const params of [
			{ question: "Grant new authority?", policy: { ...policy, kind: "approval" } },
			{ question: "User-held information?", policy: { ...policy, kind: "information" } },
			{ question: "Secret?", secure: true },
		]) {
			const requestId = `child-${params.question}`;
			const childReplies: any[] = [];
			picker.api.events.on(`ask-user-question:rpc:ask:reply:${requestId}`, (payload) => childReplies.push(payload));
			picker.api.events.emit("ask-user-question:rpc:ask", { requestId, params });
			await waitForComponent(() => childReplies[0]);
			assert.equal(picker.component(), oldComponent);
			assert.equal(childReplies[0].data.details.status, "deferred");
			assert.equal(childReplies[0].data.details.approvalId, undefined);
			assert.match(childReplies[0].data.content[0].text, /supervising agent as a blocker/);
		}
		assert.equal(picker.customCallCount(), initialCount);
	} finally { await picker.dispose(); }
});

test("autonomous approval cannot survive task completion, lifecycle changes or pending confirmation revocation", async () => {
	const picker = await loadPicker("tui");
	try {
		const mode = picker.tools.get("autonomous_mode");
		const noTask = await mode.execute("complete-missing", { action: "task_complete" }, undefined, undefined, picker.ctx);
		assert.match(noTask.content[0].text, /requires the active taskId/);
		await approveMode(picker);
		const mismatch = await mode.execute("complete-other", { action: "task_complete", taskId: "other" }, undefined, undefined, picker.ctx);
		assert.equal(mismatch.details.isActive, true);
		const complete = await mode.execute("complete", { action: "task_complete", taskId: "picker-task" }, undefined, undefined, picker.ctx);
		assert.equal(complete.details.isActive, false);
		assert.equal(picker.statuses.get("autonomous"), "Autonomous · Complete");
		for (const event of ["session_before_fork", "session_before_switch", "session_before_tree", "session_shutdown", "session_start"]) {
			picker.lifecycleHandlers.get("session_start")?.({}, picker.ctx);
			await approveMode(picker);
			picker.lifecycleHandlers.get(event)?.({}, picker.ctx);
			assert.equal((await mode.execute("status", { action: "status" }, undefined, undefined, picker.ctx)).details.isActive, false);
		}
		await prepareMode(picker);
		const count = picker.selections.length;
		const pending = mode.execute("late", { action: "on", scope: autonomousScope() }, undefined, undefined, picker.ctx);
		await waitForComponent(() => picker.selections.length > count ? true : undefined);
		await picker.commands.get("autonomous").handler("off", picker.ctx);
		picker.resolveSelection("Approve and start");
		assert.equal((await pending).details.isActive, false);
	} finally { await picker.dispose(); }
});

test("ungranted credentials block start until the credential broker verifies access", async () => {
	const picker = await loadPicker("tui");
	try {
		await prepareMode(picker);
		const mode = picker.tools.get("autonomous_mode");
		const scope = autonomousScope();
		scope.preparation.credentials = ["tracker"];
		picker.credentialCatalog.credentials.push({ name: "tracker", isGranted: false });
		const blocked = await mode.execute("blocked", { action: "on", scope }, undefined, undefined, picker.ctx);
		assert.equal(blocked.details.isActive, false);
		assert.match(blocked.content[0].text, /not verified as granted: tracker/);
		assert.equal(picker.selections.length, 0);
		picker.credentialCatalog.credentials[0].isGranted = true;
		const pending = mode.execute("ready", { action: "on", scope }, undefined, undefined, picker.ctx);
		await waitForComponent(() => picker.selections[0]);
		assert.match(picker.selections[0].title, /Credentials: tracker/);
		picker.resolveSelection("Edit scope");
		assert.equal((await pending).details.isActive, false);
		assert.match(picker.statuses.get("autonomous")!, /Preparing/);
	} finally { await picker.dispose(); }
});

test("autonomous command approval refuses expired scopes and unreadable sources before confirmation", async () => {
	const picker = await loadPicker("tui");
	try {
		const command = picker.commands.get("autonomous");
		await command.handler("on", picker.ctx);
		assert.match(picker.sentMessages[0].message.content, /grill session/);
		assert.equal(picker.sentMessages[0].options.triggerTurn, true);
		await prepareMode(picker);
		const mode = picker.tools.get("autonomous_mode");
		for (const scope of [
			{ ...autonomousScope(), expiresAt: "2000-01-01T00:00:00Z" },
			{ ...autonomousScope(), principleSources: ["missing-owner-file.md"] },
		]) {
			const result = await mode.execute("invalid", { action: "on", scope }, undefined, undefined, picker.ctx);
			assert.equal(result.details.isActive, false);
			assert.equal(picker.selections.length, 0);
		}
		await approveMode(picker);
		await command.handler("status", picker.ctx);
		assert.match(picker.notices.at(-1)!, /Autonomous policy guidance is on/);
		await command.handler("off", picker.ctx);
		assert.match(picker.notices.at(-1)!, /Autonomous policy guidance is off\./);
	} finally { await picker.dispose(); }
});

test("/autonomous resume skips the grill and offers the remembered scope", async () => {
	const picker = await loadPicker("tui");
	try {
		const command = picker.commands.get("autonomous");
		await approveMode(picker);
		await command.handler("off", picker.ctx);
		await command.handler("resume", picker.ctx);
		const message = picker.sentMessages.at(-1).message.content;
		assert.match(message, /Skip the grill interview/);
		assert.match(message, /fresh finite expiresAt/);
		assert.match(message, /Task ID: picker-task\nScope: Update the picker/);
		assert.match(message, /Protected actions: none\nPrinciple sources: .*ask-user-question\.ts\nCredentials: none\nDecisions: Update the picker only/);
		const count = picker.selections.length;
		const pending = picker.tools.get("autonomous_mode").execute("resume", { action: "on", scope: autonomousScope() }, undefined, undefined, picker.ctx);
		await waitForComponent(() => picker.selections.length > count ? true : undefined);
		picker.resolveSelection("Approve and start");
		assert.equal((await pending).details.isActive, true);
		await command.handler("off", picker.ctx);
		await command.handler("on", picker.ctx);
		await command.handler("resume", picker.ctx);
		assert.match(picker.sentMessages.at(-1).message.content, /Skip the grill interview/);
		const resumed = picker.tools.get("autonomous_mode").execute("resume-2", { action: "on", scope: autonomousScope() }, undefined, undefined, picker.ctx);
		await waitForComponent(() => picker.selections.length > count + 1 ? true : undefined);
		picker.resolveSelection("Approve and start");
		assert.equal((await resumed).details.isActive, true);
		await command.handler("off", picker.ctx);
		picker.lifecycleHandlers.get("session_before_switch")?.({}, picker.ctx);
		picker.lifecycleHandlers.get("session_start")?.({}, picker.ctx);
		await command.handler("resume", picker.ctx);
		assert.match(picker.sentMessages.at(-1).message.content, /No earlier approved scope is remembered/);
	} finally { await picker.dispose(); }
});

test("autonomous commands complete subcommands and child instances cannot enable mode", async () => {
	const picker = await loadPicker("rpc");
	try {
		const command = picker.commands.get("autonomous");
		assert.deepEqual(command.getArgumentCompletions("").map((item: any) => item.value), ["on", "resume", "off", "status"]);
		assert.deepEqual(command.getArgumentCompletions("st").map((item: any) => item.value), ["status"]);
		const result = await picker.tools.get("autonomous_mode").execute("child", { action: "on", scope: autonomousScope() }, undefined, undefined, picker.ctx);
		assert.equal(result.details.isActive, false);
		assert.equal(picker.editorCalls.length, 0);
		assert.equal(picker.confirmCalls.length, 0);
	} finally { await picker.dispose(); }
});

function settleEvent() {
	return {
		type: "agent_before_settle", outcome: "completed", continue: false, entries: [] as any[],
		context: { canContinue: false, pendingMessages: [] as any[], contextMessages: [] as any[] },
	};
}

function nativeReply(picker: Awaited<ReturnType<typeof loadPicker>>, request: any, data: unknown) {
	picker.api.events.emit(`subagents:rpc:v1:reply:${request.requestId}`, {
		version: 1, requestId: request.requestId, method: request.method, success: true, data,
	});
}

function nativePing() {
	return { version: 1, methods: ["ping", "status"], session: { sessionId: "session-1" }, capabilities: { status: true, fleetStatus: { version: 1 } } };
}

function configureNative(picker: Awaited<ReturnType<typeof loadPicker>>, totalActive = 0, omitted = totalActive) {
	picker.tools.set("subagent", { name: "subagent" });
	picker.api.events.on("subagents:rpc:v1:request", (raw) => {
		const request = raw as any;
		nativeReply(picker, request, request.method === "ping" ? nativePing()
			: { fleet: { version: 1, entries: [], totalActive, omitted } });
	});
}

function settle(picker: Awaited<ReturnType<typeof loadPicker>>, event = settleEvent()) {
	return (picker.lifecycleHandlers.get("agent_before_settle") as any)(event, picker.ctx);
}

async function modeStatus(picker: Awaited<ReturnType<typeof loadPicker>>) {
	return picker.tools.get("autonomous_mode").execute("status", { action: "status" }, undefined, undefined, picker.ctx);
}

test("an open autonomous task continues after a final answer until matching task_complete", async () => {
	const picker = await loadPicker("tui");
	try {
		configureNative(picker);
		const approved = await approveMode(picker);
		const event = settleEvent();
		event.entries.push({ type: "custom", customType: "prior-draft", data: {} });
		const result = await settle(picker, event);
		assert.equal(result.continue, true);
		assert.equal(event.context.canContinue, false);
		assert.equal(result.entries[0], event.entries[0]);
		assert.equal(result.entries.length, 2);
		assert.equal(result.entries[1].type, "custom_message");
		assert.equal(result.entries[1].details.approvalId, approved.details.approval.approvalId);
		assert.equal(result.entries[1].details.provenance, "automatic-policy-guidance");
		assert.match(result.entries[1].content, /AUTOMATIC POLICY GUIDANCE/);
		assert.equal((await modeStatus(picker)).details.isActive, true);
		const mode = picker.tools.get("autonomous_mode");
		await mode.execute("mismatch", { action: "task_complete", taskId: "other" }, undefined, undefined, picker.ctx);
		assert.equal((await settle(picker)).continue, true);
		await mode.execute("complete", { action: "task_complete", taskId: "picker-task" }, undefined, undefined, picker.ctx);
		assert.equal(await settle(picker), undefined);
	} finally { await picker.dispose(); }
});

test("continuation stops when the agent makes no progress after a nudge while questions are deferred", async () => {
	const picker = await loadPicker("tui");
	try {
		configureNative(picker);
		const scope = autonomousScope();
		await approveMode(picker, scope);
		const deferral = { question: "Extend the budget?", policy: { taskId: scope.taskId, scope: scope.scope, kind: "approval" } };
		await picker.tool.execute("deferred", deferral, undefined, undefined, picker.ctx);
		await picker.tool.execute("repeat", deferral, undefined, undefined, picker.ctx);
		assert.match(picker.statuses.get("autonomous")!, /Running · 1 deferred/);
		const nudge = { role: "custom", customType: "autonomous-continuation", content: "continue" };
		const working = settleEvent();
		working.context.contextMessages.push(nudge, { role: "assistant", content: [{ type: "toolCall", name: "bash" }] });
		assert.equal((await settle(picker, working)).continue, true);
		const askingOnly = settleEvent();
		askingOnly.context.contextMessages.push(nudge, { role: "assistant", content: [
			{ type: "toolCall", name: "ask_user_question" }, { type: "toolCall", name: "autonomous_mode" },
		] });
		assert.equal(await settle(picker, askingOnly), undefined);
		assert.match(picker.statuses.get("autonomous")!, /Waiting on you · 1 deferred/);
		const idle = settleEvent();
		idle.context.contextMessages.push(nudge, { role: "assistant", content: [{ type: "text", text: "Only deferred items remain." }] });
		assert.equal(await settle(picker, idle), undefined);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked").slice(-1), [
			{ channel: "herdr:blocked", payload: { active: true, label: "Deferred autonomous questions" } },
		]);
		const complete = await picker.tools.get("autonomous_mode").execute("complete", { action: "task_complete", taskId: scope.taskId }, undefined, undefined, picker.ctx);
		assert.match(complete.content[0].text, /task_complete refused\. Approval is unchanged\. Deferred questions that still wait on the user:\n  • Extend the budget\?\n/);
		assert.equal((await modeStatus(picker)).details.isActive, true);
		const herdrCount = picker.emitted.filter(({ channel }) => channel === "herdr:blocked").length;
		for (const source of ["extension", "rpc", "interactive"]) {
			picker.lifecycleHandlers.get("input")?.({ source }, picker.ctx);
			assert.match(picker.statuses.get("autonomous")!, /Waiting on you · 1 deferred/);
		}
		assert.equal(picker.emitted.filter(({ channel }) => channel === "herdr:blocked").length, herdrCount);
		assert.match((await modeStatus(picker)).content[0].text, /Deferred questions:\n  • Extend the budget\?/);
		const startRun = (messageType: string) => {
			picker.lifecycleHandlers.get("before_agent_start")?.({ messageType }, picker.ctx);
			picker.lifecycleHandlers.get("agent_start")?.({}, picker.ctx);
		};
		startRun("custom");
		assert.match(picker.statuses.get("autonomous")!, /Running · 1 deferred/);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked").slice(-1), [
			{ channel: "herdr:blocked", payload: { active: false } },
		]);
		picker.lifecycleHandlers.get("input")?.({ source: "interactive" }, picker.ctx);
		startRun("custom");
		startRun("user");
		picker.lifecycleHandlers.get("input")?.({ source: "extension" }, picker.ctx);
		startRun("user");
		assert.match(picker.statuses.get("autonomous")!, /Running · 1 deferred/);
		picker.ctx.ui.setStatus("autonomous", "Autonomous · Connection retry 12:00 · /autonomous off");
		picker.lifecycleHandlers.get("input")?.({ source: "rpc" }, picker.ctx);
		assert.match(picker.statuses.get("autonomous")!, /Running · 1 deferred/);
		assert.equal(await settle(picker, idle), undefined);
		picker.lifecycleHandlers.get("input")?.({ source: "interactive" }, picker.ctx);
		picker.lifecycleHandlers.get("before_agent_start")?.({ messageType: "user" }, picker.ctx);
		assert.match(picker.statuses.get("autonomous")!, /Running · \/autonomous off/);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "herdr:blocked").slice(-1), [
			{ channel: "herdr:blocked", payload: { active: false } },
		]);
		picker.lifecycleHandlers.get("agent_start")?.({}, picker.ctx);
		assert.equal((await settle(picker, idle)).continue, true);
		assert.match(picker.statuses.get("autonomous")!, /Running · \/autonomous off/);
	} finally { await picker.dispose(); }
});

test("running child work is not reported as waiting on the user", async () => {
	const picker = await loadPicker("tui");
	try {
		configureNative(picker, 1);
		const scope = autonomousScope();
		await approveMode(picker, scope);
		await picker.tool.execute("deferred", { question: "Extend the budget?", policy: { taskId: scope.taskId, scope: scope.scope, kind: "approval" } }, undefined, undefined, picker.ctx);
		const idle = settleEvent();
		idle.context.contextMessages.push({ role: "custom", customType: "autonomous-continuation", content: "continue" }, { role: "assistant", content: [{ type: "text", text: "Waiting on the child." }] });
		assert.equal(await settle(picker, idle), undefined);
		assert.doesNotMatch(picker.statuses.get("autonomous")!, /Waiting on you/);
		assert.deepEqual(picker.emitted.filter(({ channel, payload }) => channel === "herdr:blocked" && (payload as any).label === "Deferred autonomous questions"), []);
	} finally { await picker.dispose(); }
});

test("deferral keeps secrets silent, sanitizes child text, clears on revocation and leaves preparation interactive", async () => {
	const picker = await loadPicker("tui");
	try {
		configureNative(picker);
		await picker.tools.get("autonomous_mode").execute("prepare", { action: "prepare" }, undefined, undefined, picker.ctx);
		const previous = picker.component();
		const preparing = picker.tool.execute("prep", { question: "May I widen scope?", policy: { taskId: "t", scope: "s", kind: "approval" } }, undefined, undefined, picker.ctx);
		const component = await waitForComponent(() => picker.component() !== previous ? picker.component() : undefined);
		component.handleInput("No.");
		component.handleInput("ENTER");
		assert.equal((await preparing).details.provenance, "interactive-user");
		const scope = autonomousScope();
		await approveMode(picker, scope);
		const secret = await picker.tool.execute("secret", { question: "Token?", secure: true, policy: { taskId: scope.taskId, scope: scope.scope, kind: "routine" } }, undefined, undefined, picker.ctx);
		assert.equal(secret.details.status, "deferred");
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "ask-user-question:secret"), []);
		const replies: any[] = [];
		picker.api.events.on("ask-user-question:rpc:ask:reply:child-multiline", (payload) => replies.push(payload));
		picker.api.events.emit("ask-user-question:rpc:ask", { requestId: "child-multiline", params: { question: "Line one\n\u001b\u202eline\u200btwo", policy: { taskId: scope.taskId, scope: scope.scope, kind: "information" } } });
		await waitForComponent(() => replies[0]);
		assert.match((await modeStatus(picker)).content[0].text, /Deferred questions:\n  • Token\?\n  • Line one line two$/);
		await picker.tool.execute("long", { question: "😀".repeat(301), policy: { taskId: scope.taskId, scope: scope.scope, kind: "information" } }, undefined, undefined, picker.ctx);
		assert.ok((await modeStatus(picker)).content[0].text.endsWith(`  • ${"😀".repeat(300)}`));
		await picker.tool.execute("invisible", { question: "\u200b\u202e", policy: { taskId: scope.taskId, scope: scope.scope, kind: "information" } }, undefined, undefined, picker.ctx);
		assert.match((await modeStatus(picker)).content[0].text, /  • \(question had no visible text\)$/);
		await picker.commands.get("autonomous").handler("off", picker.ctx);
		await approveMode(picker, scope);
		assert.doesNotMatch((await modeStatus(picker)).content[0].text, /Deferred questions/);
	} finally { await picker.dispose(); }
});

test("exhausted connection retries resume only while autonomous approval remains active", async (t) => {
	const picker = await loadPicker("tui");
	try {
		await approveMode(picker);
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const failed = () => {
			picker.lifecycleHandlers.get("message_end")?.({ message: { role: "assistant", stopReason: "error", errorMessage: "Retry failed after 10 attempts: Connection error." } }, picker.ctx);
			picker.lifecycleHandlers.get("agent_settled")?.({ aborted: false }, picker.ctx);
		};
		failed();
		assert.match(picker.statuses.get("autonomous")!, /Connection retry/);
		t.mock.timers.tick(29_999);
		assert.equal(picker.sentMessages.length, 0);
		t.mock.timers.tick(1);
		assert.equal(picker.sentMessages.length, 1);
		assert.equal(picker.sentMessages[0].message.customType, "autonomous-connection-retry");
		assert.equal(picker.sentMessages[0].options.triggerTurn, true);
		failed();
		t.mock.timers.tick(30_000);
		assert.equal(picker.sentMessages.length, 1);
		await picker.commands.get("autonomous").handler("off", picker.ctx);
		t.mock.timers.tick(300_000);
		assert.equal(picker.sentMessages.length, 1);
		failed();
		t.mock.timers.tick(300_000);
		assert.equal(picker.sentMessages.length, 1);
	} finally { t.mock.timers.reset(); await picker.dispose(); }
});

test("live native jobs including omitted entries permit waiting without another wake owner", async () => {
	const picker = await loadPicker("tui");
	try {
		configureNative(picker, 5, 5);
		await approveMode(picker);
		assert.equal(await settle(picker), undefined);
		assert.equal((await modeStatus(picker)).details.isActive, true);
		assert.deepEqual(picker.emitted.filter(({ channel }) => channel === "subagents:rpc:v1:request").map(({ payload }) => (payload as any).method), ["ping", "status"]);
		assert.equal(picker.emitted.some(({ channel }) => /complete|wake|bg_wait/.test(channel)), false);
	} finally { await picker.dispose(); }
});

test("abort, error, pending input and existing continuation never start another autonomous request", async () => {
	const picker = await loadPicker("tui");
	try {
		await approveMode(picker);
		for (const changes of [{ outcome: "aborted" }, { outcome: "error" }, { continue: true }, { context: { ...settleEvent().context, pendingMessages: [{}] } }]) {
			assert.equal(await settle(picker, { ...settleEvent(), ...changes }), undefined);
		}
		picker.ctx.signal = AbortSignal.abort();
		assert.equal(await settle(picker), undefined);
		assert.equal(picker.emitted.some(({ channel }) => channel === "subagents:rpc:v1:request"), false);
	} finally { await picker.dispose(); }
});

test("asynchronous native reads cannot revive revoked, replaced, expired, aborted or input-owned sessions", async () => {
	for (const change of ["off", "replacement", "switch", "session-id", "expiry", "abort", "pending"] as const) {
		const picker = await loadPicker("tui");
		try {
			const approved = await approveMode(picker);
			const controller = new AbortController();
			picker.ctx.signal = controller.signal;
			let heldRequest: any;
			picker.api.events.on("subagents:rpc:v1:request", (raw) => {
				const request = raw as any;
				if (request.method === "ping") nativeReply(picker, request, nativePing());
				else heldRequest = request;
			});
			const pending = settle(picker);
			await waitForComponent(() => heldRequest);
			if (change === "off") await picker.commands.get("autonomous").handler("off", picker.ctx);
			if (change === "replacement") {
				await picker.commands.get("autonomous").handler("off", picker.ctx);
				await approveMode(picker);
			}
			if (change === "switch") picker.lifecycleHandlers.get("session_before_switch")?.({}, picker.ctx);
			if (change === "session-id") picker.ctx.sessionManager.getSessionId = () => "other-session";
			if (change === "expiry") approved.details.approval.expiresAt = "2000-01-01T00:00:00Z";
			if (change === "abort") controller.abort();
			if (change === "pending") picker.ctx.hasPendingMessages = () => true;
			nativeReply(picker, heldRequest, { fleet: { version: 1, entries: [], totalActive: 0, omitted: 0 } });
			assert.equal(await pending, undefined, change);
			assert.equal(picker.notices.some((notice) => notice.includes("AUTONOMOUS BLOCKER")), false, change);
		} finally { await picker.dispose(); }
	}
});

test("invalid native contracts report blockers without revoking approval or closing the task", async () => {
	for (const fault of ["version", "correlation", "failure", "capability", "session", "fleet", "overflow"] as const) {
		const picker = await loadPicker("tui");
		try {
			await approveMode(picker);
			picker.api.events.on("subagents:rpc:v1:request", (raw) => {
				const request = raw as any;
				if (fault === "version" || fault === "correlation" || fault === "failure") {
					picker.api.events.emit(`subagents:rpc:v1:reply:${request.requestId}`, {
						version: fault === "version" ? 2 : 1, requestId: fault === "correlation" ? "wrong" : request.requestId,
						method: request.method, success: fault !== "failure", data: nativePing(),
					});
				} else if (request.method === "ping") {
					const data = nativePing();
					if (fault === "capability") data.capabilities.fleetStatus.version = 2;
					if (fault === "session") data.session.sessionId = "wrong";
					nativeReply(picker, request, data);
				} else nativeReply(picker, request, { fleet: { version: 1, entries: [], totalActive: fault === "fleet" ? -1 : 0, omitted: 1 } });
			});
			const result = await settle(picker);
			assert.equal(result.continue, undefined, fault);
			assert.match(result.entries[0].content, /Compatibility blocker/);
			assert.equal(result.entries[0].details.isTaskComplete, false);
			assert.equal(result.entries[0].details.isActive, true);
			assert.equal((await modeStatus(picker)).details.isActive, true);
		} finally { await picker.dispose(); }
	}
});

test("a host without native tools needs no dependency, but missing advertised RPC is a bounded blocker", async () => {
	for (const presence of ["absent", "tool", "ready", "notice", "status-timeout"] as const) {
		const picker = await loadPicker("tui");
		try {
			await approveMode(picker);
			if (presence === "tool") picker.tools.set("subagent", { name: "subagent" });
			if (presence === "ready") picker.api.events.emit("subagents:rpc:v1:ready", nativePing());
			if (presence === "status-timeout") picker.api.events.on("subagents:rpc:v1:request", (raw) => {
				const request = raw as any;
				if (request.method === "ping") nativeReply(picker, request, nativePing());
			});
			const event = settleEvent();
			if (presence === "notice") event.context.contextMessages.push({ role: "custom", customType: "subagent-notify", content: "" });
			const result = await settle(picker, event);
			assert.equal(result.continue === true, presence === "absent");
			assert.equal((await modeStatus(picker)).details.isActive, true);
			assert.equal(picker.emitted.filter(({ channel }) => channel === "subagents:rpc:v1:request").length, presence === "status-timeout" ? 2 : 1);
		} finally { await picker.dispose(); }
	}
});

test("native reminder ownership and later-hook exhaustion cannot be restarted by autonomous mode", async () => {
	for (const customType of ["subagent-supervisor-blocked", "subagent-completion-unhandled"]) {
		const picker = await loadPicker("tui");
		try {
			configureNative(picker);
			await approveMode(picker);
			const event = settleEvent();
			event.context.contextMessages.push({ role: "custom", customType: customType === "subagent-supervisor-blocked" ? "subagent_supervisor_request" : "subagent-notify", content: "" });
			assert.equal(await settle(picker, event), undefined);
			assert.equal(picker.emitted.some(({ channel }) => /complete|wake|bg_wait/.test(channel)), false);
			const nativeEntry = { type: "custom_message", customType, timestamp: new Date().toISOString(), content: "", details: { blocked: true } };
			picker.branch.push(nativeEntry);
			picker.lifecycleHandlers.get("agent_settled")?.({}, picker.ctx);
			assert.equal((await modeStatus(picker)).details.isActive, true);
			assert.match(picker.notices.at(-1)!, /Native reminder budget exhausted/);
			assert.equal(picker.branch.at(-1).data.isTaskComplete, false);
			assert.equal((await settle(picker)).continue, undefined);
			const composed = await settle(picker, { ...settleEvent(), entries: [nativeEntry] });
			assert.equal(composed.continue, undefined);
			assert.equal(composed.entries.at(-1).details.isTaskComplete, false);
			assert.equal((await modeStatus(picker)).details.isActive, true);
		} finally { await picker.dispose(); }
	}
});

function presentationRequest(picker: Awaited<ReturnType<typeof loadPicker>>, payload: Record<string, unknown>) {
	const replies: any[] = [];
	const requestId = "presentation";
	picker.api.events.on(`ask-user-question:rpc:ask:reply:${requestId}`, (reply) => replies.push(reply));
	picker.api.events.emit("ask-user-question:rpc:ask", { requestId, ...payload });
	return replies;
}

async function flushPresentation() {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

test("presentation acknowledgment follows render once and blocks approve, reject and defer until resolved", { timeout: 5_000 }, async () => {
	for (const choice of [0, 1, 2]) {
		const picker = await loadPicker("tui", false, 80);
		try {
			let acknowledge!: () => void;
			let calls = 0;
			let rendered = "";
			const params = {
				question: "Review?",
				details: "  exact proposal\n\nreason and evidence  ",
				options: [{ label: " Approve ", value: " approve " }, { label: "Reject" }, { label: "Defer" }],
			};
			const replies = presentationRequest(picker, {
				params,
				onPresented: () => {
					calls++;
					assert.ok(rendered.includes(params.details));
					assert.match(rendered, /1\.  Approve /);
					assert.match(rendered, /Enter select/);
					return new Promise<void>((resolve) => { acknowledge = resolve; });
				},
			});
			const component = await waitForComponent(picker.component);
			assert.equal(calls, 0);
			component.handleInput("ENTER");
			rendered = component.render(80).join("\n");
			await flushPresentation();
			assert.equal(calls, 1);
			component.render(40);
			for (const key of ["DOWN", "1", "2", "3", "a", "r", "d", "SPACE", "ENTER", "\u001b[<0;1;1M"]) component.handleInput(key);
			await flushPresentation();
			assert.equal(replies.length, 0);
			acknowledge();
			await flushPresentation();
			for (let index = 0; index < choice; index++) component.handleInput("DOWN");
			component.handleInput("ENTER");
			await flushPresentation();
			assert.equal(calls, 1);
			assert.equal(replies.length, 1);
			assert.equal(replies[0].data.details.status, "answered");
			assert.equal(replies[0].data.details.provenance, "interactive-user");
			assert.equal(replies[0].data.details.context, params.details);
			assert.equal(replies[0].data.details.answers[0].value, params.options[choice].value ?? params.options[choice].label);
			component.handleInput("ENTER");
			await flushPresentation();
			assert.equal(replies.length, 1);
		} finally { await picker.dispose(); }
	}
});

test("presentation cancellation, failure, abort and session invalidation cannot revive late choices", { timeout: 5_000 }, async () => {
	for (const ending of ["escape", "failure", "throw", "invalid-return", "abort", "dispose", "session_start", "session_before_switch", "session_before_fork", "session_before_tree", "session_shutdown", "session-id"]) {
		const picker = await loadPicker("tui", true, 80);
		const signal = createTrackedAbortSignal();
		try {
			let acknowledge!: () => void;
			let reject!: (reason: unknown) => void;
			const replies = presentationRequest(picker, {
				params: { question: "Review?", details: "exact", options: [{ label: "Approve" }, { label: "Reject" }] },
				signal: signal.signal,
				onPresented: () => {
					if (ending === "throw") throw new Error("private callback failure");
					if (ending === "invalid-return") return undefined;
					return new Promise<void>((resolve, fail) => { acknowledge = resolve; reject = fail; });
				},
			});
			const component = await waitForComponent(picker.component);
			await flushPresentation();
			if (ending === "escape") component.handleInput("ESC");
			else if (ending === "failure") reject(new Error("private callback failure"));
			else if (ending === "abort") signal.abort();
			else if (ending === "dispose") component.dispose();
			else if (ending === "session-id") picker.ctx.sessionManager.getSessionId = () => "changed";
			else if (ending.startsWith("session_")) picker.lifecycleHandlers.get(ending)?.({}, picker.ctx);
			if (ending !== "failure") acknowledge?.();
			await flushPresentation();
			component.handleInput("ENTER");
			await flushPresentation();
			assert.equal(replies.length, 1, ending);
			assert.equal(replies[0].data.details.status, "cancelled", ending);
			assert.equal(replies[0].data.details.provenance, undefined, ending);
			assert.doesNotMatch(JSON.stringify(replies), /private callback failure/);
			assert.equal(signal.listenerCount(), 0, ending);
		} finally { await picker.dispose(); }
	}
});

test("presentation gating covers free text and multi-select without consuming early input", { timeout: 5_000 }, async () => {
	for (const isMulti of [false, true]) {
		const picker = await loadPicker("tui", true, 80);
		try {
			let acknowledge!: () => void;
			const replies = presentationRequest(picker, {
				params: { question: "Review?", ...(isMulti ? { multiSelect: true, options: [{ label: "Approve" }, { label: "Reject" }] } : {}) },
				onPresented: () => new Promise<void>((resolve) => { acknowledge = resolve; }),
			});
			const component = await waitForComponent(picker.component);
			await flushPresentation();
			for (const key of ["early", "SPACE", "ENTER", "DOWN"]) component.handleInput(key);
			assert.equal(replies.length, 0);
			acknowledge();
			await flushPresentation();
			for (const key of isMulti ? ["SPACE", "DOWN", "DOWN", "DOWN", "ENTER"] : ["fresh", "ENTER"]) component.handleInput(key);
			await flushPresentation();
			assert.equal(replies[0].data.details.status, "answered");
			assert.equal(replies[0].data.details.answers[0].value, isMulti ? "Approve" : "fresh");
		} finally { await picker.dispose(); }
	}
});

test("invalid supplied presentation callbacks fail closed while omitted callbacks retain immediate selection", { timeout: 5_000 }, async () => {
	for (const onPresented of [undefined, null, false, "callback", 1, {}]) {
		const picker = await loadPicker("tui", true, 80);
		try {
			const replies = presentationRequest(picker, { params: { question: "Review?" }, onPresented });
			await flushPresentation();
			assert.equal(replies[0].success, false);
			assert.equal(picker.customCallCount(), 0);
		} finally { await picker.dispose(); }
	}
	const picker = await loadPicker("tui", false, 80);
	try {
		const replies = presentationRequest(picker, { params: { question: "Review?", options: [{ label: "Approve" }, { label: "Reject" }] } });
		const component = await waitForComponent(picker.component);
		component.handleInput("ENTER");
		await flushPresentation();
		assert.equal(replies[0].data.details.status, "answered");
	} finally { await picker.dispose(); }
});

test("presentation uses a captured proposal even if the caller mutates its request while queued", { timeout: 5_000 }, async () => {
	const picker = await loadPicker("tui", true, 80);
	try {
		const params = { question: "Review?", details: "original exact bytes", options: [{ label: "Approve" }, { label: "Reject" }] };
		const replies = presentationRequest(picker, { params, onPresented: async () => {} });
		params.details = "replacement bytes";
		params.options[0].label = "replacement choice";
		const component = await waitForComponent(picker.component);
		await flushPresentation();
		assert.match(component.render(80).join("\n"), /original exact bytes/);
		component.handleInput("ENTER");
		await flushPresentation();
		assert.equal(replies[0].data.details.answers[0].label, "Approve");
		assert.equal(replies[0].data.details.context, "original exact bytes");
	} finally { await picker.dispose(); }
});


test("presentation scroll and resize keep exact long details accessible while acknowledgment gates choices", { timeout: 5_000 }, async () => {
	const picker = await loadPicker("tui", true, 24);
	try {
		let acknowledge!: () => void;
		let calls = 0;
		const details = Array.from({ length: 40 }, (_, index) => `proof-${index}  `).join("\n");
		const replies = presentationRequest(picker, {
			params: { question: "Review?", details, options: [{ label: "Approve" }, { label: "Reject" }] },
			onPresented: () => { calls++; return new Promise<void>((resolve) => { acknowledge = resolve; }); },
		});
		const component = await waitForComponent(picker.component);
		await flushPresentation();
		const frames: string[] = [];
		for (let page = 0; page < 50; page++) {
			const lines = component.render(60);
			assert.ok(lines.length <= 11);
			assert.match(lines.join("\n"), /Approve/);
			frames.push(lines.join("\n"));
			component.handleInput("CTRL_d");
			component.handleInput("ENTER");
		}
		for (let index = 0; index < 40; index++) assert.ok(frames.some((frame) => frame.includes(`proof-${index}  `)));
		assert.equal(replies.length, 0);
		picker.terminal.rows = 40;
		component.render(40);
		assert.equal(calls, 1);
		acknowledge();
		await flushPresentation();
		component.handleInput("ENTER");
		await flushPresentation();
		assert.equal(replies[0].data.details.context, details);
		assert.equal(replies[0].data.details.status, "answered");
	} finally { await picker.dispose(); }
});

test("native management can acknowledge and select its single explicit option", { timeout: 5_000 }, async () => {
	for (const option of [{ label: "Approve", value: "approve" }, { label: "Detach only", value: "detach" }]) {
		const picker = await loadPicker("tui", false, 80);
		try {
			let acknowledge!: () => void;
			let calls = 0;
			const replies = presentationRequest(picker, {
				params: { question: "Apply this exact approved-memory change?", details: "Exact management preview", options: [option] },
				onPresented: () => { calls++; return new Promise<void>((resolve) => { acknowledge = resolve; }); },
			});
			const component = await waitForComponent(picker.component);
			component.render(80);
			await flushPresentation();
			component.handleInput("ENTER");
			assert.equal(calls, 1);
			assert.equal(replies.length, 0);
			acknowledge();
			await flushPresentation();
			component.handleInput("ENTER");
			await flushPresentation();
			assert.equal(replies[0].data.details.status, "answered");
			assert.equal(replies[0].data.details.provenance, "interactive-user");
			assert.equal(replies[0].data.details.answers[0].value, option.value);
		} finally { await picker.dispose(); }
	}
});

test("native tab previews render bounded tab symbols and retain exact returned context", { timeout: 5_000 }, async () => {
	const picker = await loadPicker("tui", false, 80);
	try {
		const details = "\tIndented\tclaim\n\tEvidence";
		const replies = presentationRequest(picker, {
			params: { question: "Review?", details, options: [{ label: "Approve" }, { label: "Reject" }] },
			onPresented: async () => {},
		});
		const component = await waitForComponent(picker.component);
		const lines = component.render(40);
		assert.match(lines.join("\n"), /␉Indented␉claim/);
		assert.match(lines.join("\n"), /␉Evidence/);
		assert.ok(lines.every((line) => !line.includes("\t") && line.length <= 40));
		await flushPresentation();
		component.handleInput("ENTER");
		await flushPresentation();
		assert.equal(replies[0].data.details.status, "answered");
		assert.equal(replies[0].data.details.context, details);
	} finally { await picker.dispose(); }
});
