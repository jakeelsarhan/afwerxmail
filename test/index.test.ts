import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { handleEmail, type AttachmentPoster } from "../src/index";

const SITE = "https://gold-cohort-virtual-assistant.onrender.com/inbound/afwerx";
const SECRET = "unit-test-secret";

type TestEnv = Env & {
	ALLOWED_SENDERS: string;
	FORWARD_TO: string;
	ROUTE_ADDRESS: string;
	SITE_INGEST_URL: string;
	AFWERX_MAIL_SECRET?: string;
};

function streamFrom(text: string): ReadableStream<Uint8Array> {
	const bytes = new TextEncoder().encode(text);
	return new ReadableStream({
		start(controller) {
			controller.enqueue(bytes);
			controller.close();
		},
	});
}

function attachmentMessage(to: string, parts: { filename: string; text: string; type?: string }[]) {
	const boundary = "afwerx-bound";
	const chunks = [
		"From: person@example.com",
		`To: ${to}`,
		"Subject: A pocket essay",
		"Message-ID: <one@example.com>",
		"MIME-Version: 1.0",
		`Content-Type: multipart/mixed; boundary=${boundary}`,
		"",
		`--${boundary}`,
		"Content-Type: text/plain; charset=utf-8",
		"",
		"This body is not an attachment.",
	];
	for (const part of parts) {
		chunks.push(
			`--${boundary}`,
			`Content-Type: ${part.type || "text/plain"}; name="${part.filename}"`,
			`Content-Disposition: attachment; filename="${part.filename}"`,
			"Content-Transfer-Encoding: base64",
			"",
			btoa(part.text),
		);
	}
	chunks.push(`--${boundary}--`, "");
	const forward = vi.fn<ForwardableEmailMessage["forward"]>();
	const setReject = vi.fn<ForwardableEmailMessage["setReject"]>();
	return {
		message: {
			from: "person@example.com",
			to,
			raw: streamFrom(chunks.join("\r\n")),
			forward,
			setReject,
		} as unknown as ForwardableEmailMessage,
		forward,
		setReject,
	};
}

function createEnv(overrides: Partial<TestEnv> = {}): TestEnv {
	return {
		ASSETS: {} as Fetcher,
		ALLOWED_SENDERS: "trusted@partner.example",
		FORWARD_TO: "owner@mailbox.example",
		ROUTE_ADDRESS: "support@company.example",
		SITE_INGEST_URL: SITE,
		AFWERX_MAIL_SECRET: SECRET,
		...overrides,
	};
}

function htmlAssets(html: string): Fetcher {
	return {
		fetch: vi.fn(() =>
			Promise.resolve(
				new Response(html, { headers: { "Content-Type": "text/html" } }),
			),
		),
	} as unknown as Fetcher;
}

function okPost(): AttachmentPoster {
	return vi.fn(async () => new Response("saved\n", { status: 200 })) as unknown as AttachmentPoster;
}

function postedHeaders(post: AttachmentPoster): Record<string, string> {
	const call = vi.mocked(post).mock.calls[0];
	const init = call[1] as RequestInit;
	const headers = init.headers as Record<string, string>;
	return headers;
}

describe("Email Routing Worker", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("serves setup guidance", async () => {
		const response = await SELF.fetch("https://example.com");

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		const html = await response.text();
		expect(html).toContain("Email Routing starter");
		expect(html).toContain("configuration-warning");
	});

	it("renders configured addresses without exposing the allowlist", async () => {
		const response = await worker.fetch(
			new Request("https://worker.test/"),
			createEnv({
				ALLOWED_SENDERS: "private-sender@test.invalid",
				ASSETS: htmlAssets(`
					<span id="route-address"></span>
					<span id="forward-to"></span>
					<span id="allowed-senders-state"></span>
					<div id="configuration-warning">Configure</div>
				`),
				FORWARD_TO: "destination@test.invalid",
				ROUTE_ADDRESS: "support@test.invalid",
			}),
		);
		const html = await response.text();

		expect(html).toContain("support@test.invalid");
		expect(html).toContain("destination@test.invalid");
		expect(html).toContain("Configured");
		expect(html).not.toContain("private-sender@test.invalid");
		expect(html).not.toContain("configuration-warning");
	});

	it("posts each attachment with the local-part and the secret", async () => {
		const { message, forward, setReject } = attachmentMessage("TEST@afwerx.dev", [
			{ filename: "SampleTxt.txt", text: "Chapter one of the mailed book." },
			{ filename: "Notes.docx", text: "not a book", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
		]);
		const post = okPost();
		const logs: string[] = [];
		vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
			logs.push(args.map(String).join(" "));
		});

		await handleEmail(message, createEnv(), post);

		expect(vi.mocked(post)).toHaveBeenCalledTimes(2);
		const calls = vi.mocked(post).mock.calls;
		expect(calls[0][0]).toBe(SITE);
		expect(calls[1][0]).toBe(SITE);
		const first = postedHeaders(post);
		expect(first["X-Afwerx-Local"]).toBe("test");
		expect(first["X-Afwerx-Secret"]).toBe(SECRET);
		expect(first["X-Afwerx-Filename"]).toBe(encodeURIComponent("SampleTxt.txt"));
		expect(String(calls[0][0])).not.toContain(SECRET);
		const body = (calls[0][1] as RequestInit).body as Uint8Array;
		expect(new TextDecoder().decode(body)).toBe("Chapter one of the mailed book.");
		expect(forward).not.toHaveBeenCalled();
		expect(setReject).not.toHaveBeenCalled();
		expect(logs.join("\n")).not.toContain(SECRET);
		expect(logs.join("\n")).not.toContain("Chapter one");
	});

	it("posts jake and flaria mail for the site to ignore", async () => {
		for (const to of ["jake@afwerx.dev", "Flaria@afwerx.dev", "owner@afwerx.dev"]) {
			const { message, forward, setReject } = attachmentMessage(to, [
				{ filename: "Secret.txt", text: "Do not keep this body." },
			]);
			const post = okPost();
			await handleEmail(message, createEnv(), post);
			expect(postedHeaders(post)["X-Afwerx-Local"]).toBe(to.split("@")[0].toLowerCase());
			expect(forward).not.toHaveBeenCalled();
			expect(setReject).not.toHaveBeenCalled();
		}
	});

	it("accepts mail with no attachment and does not forward it", async () => {
		const { message, forward, setReject } = attachmentMessage("test@afwerx.dev", []);
		const post = okPost();
		await handleEmail(message, createEnv(), post);
		expect(vi.mocked(post)).not.toHaveBeenCalled();
		expect(forward).not.toHaveBeenCalled();
		expect(setReject).not.toHaveBeenCalled();
	});

	it("logs a site failure and does not forward to Gmail", async () => {
		const { message, forward, setReject } = attachmentMessage("test@afwerx.dev", [
			{ filename: "SampleTxt.txt", text: "Chapter one of the mailed book." },
		]);
		const post = vi.fn(async () => {
			throw new Error("connect failed");
		}) as unknown as AttachmentPoster;
		const logs: string[] = [];
		vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
			logs.push(args.map(String).join(" "));
		});

		await handleEmail(message, createEnv(), post);

		expect(forward).not.toHaveBeenCalled();
		expect(setReject).not.toHaveBeenCalled();
		expect(logs.join("\n")).toContain("error=Error");
		expect(logs.join("\n")).not.toContain(SECRET);
		expect(logs.join("\n")).not.toContain("Chapter one");
	});

	it("logs an HTTP failure and does not forward", async () => {
		const { message, forward, setReject } = attachmentMessage("test@afwerx.dev", [
			{ filename: "SampleTxt.txt", text: "Chapter one of the mailed book." },
		]);
		const post = vi.fn(async () => new Response("no\n", { status: 503 })) as unknown as AttachmentPoster;

		await handleEmail(message, createEnv(), post);

		expect(vi.mocked(post)).toHaveBeenCalledOnce();
		expect(forward).not.toHaveBeenCalled();
		expect(setReject).not.toHaveBeenCalled();
	});

	it("does not post when the secret is missing, and still does not forward", async () => {
		const { message, forward, setReject } = attachmentMessage("test@afwerx.dev", [
			{ filename: "SampleTxt.txt", text: "Chapter one of the mailed book." },
		]);
		const post = okPost();

		await handleEmail(message, createEnv({ AFWERX_MAIL_SECRET: " " }), post);

		expect(vi.mocked(post)).not.toHaveBeenCalled();
		expect(forward).not.toHaveBeenCalled();
		expect(setReject).not.toHaveBeenCalled();
	});
});
