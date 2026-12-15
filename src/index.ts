import PostalMime, { type Attachment, type Email } from "postal-mime";

function allowedSenders(value: string): Set<string> {
	return new Set(
		value
			.split(",")
			.map((sender) => sender.trim().toLowerCase())
			.filter(Boolean),
	);
}

function needsConfiguration(values: string[]): boolean {
	return values.some(
		(value) => !value.trim() || /\b[a-z0-9.-]+\.example\b/i.test(value),
	);
}

async function renderSetupPage(request: Request, env: Env): Promise<Response> {
	const response = await env.ASSETS.fetch(request);
	if (!response.ok) {
		return response;
	}

	const sendersConfigured = allowedSenders(env.ALLOWED_SENDERS).size > 0;
	const showWarning = needsConfiguration([
		env.ROUTE_ADDRESS,
		env.FORWARD_TO,
		env.ALLOWED_SENDERS,
	]);

	return new HTMLRewriter()
		.on("#route-address", {
			element(element) {
				element.setInnerContent(env.ROUTE_ADDRESS);
			},
		})
		.on("#forward-to", {
			element(element) {
				element.setInnerContent(env.FORWARD_TO);
			},
		})
		.on("#allowed-senders-state", {
			element(element) {
				element.setInnerContent(
					sendersConfigured ? "Configured" : "Not configured",
				);
			},
		})
		.on("#configuration-warning", {
			element(element) {
				if (!showWarning) {
					element.remove();
				}
			},
		})
		.transform(response);
}

const POST_BYTES = 20 * 1024 * 1024;

type MailEnv = Env & { AFWERX_MAIL_SECRET?: string };

export type AttachmentPoster = (
	url: string,
	init?: RequestInit,
) => Promise<Response>;

function logToken(value: string): string {
	const local = value.toLowerCase();
	if (/^[a-z0-9._+-]{1,64}$/.test(local)) {
		return local;
	}
	return "other";
}

function logLine(fields: Record<string, string | number>): void {
	const parts = Object.entries(fields).map(([key, value]) => `${key}=${value}`);
	console.log(`afwerx ${parts.join(" ")}`);
}

function recipientLocal(to: string): string {
	const trimmed = (to || "").trim();
	const angled = trimmed.match(/<([^>]+)>/);
	const address = (angled ? angled[1] : trimmed).trim();
	const at = address.lastIndexOf("@");
	return (at === -1 ? address : address.slice(0, at)).trim().toLowerCase();
}

function headerToken(value: string, limit: number): string {
	const clean = value.replace(/[\r\n]+/g, " ").trim().slice(0, limit);
	return encodeURIComponent(clean);
}

function mimeToken(value: string): string {
	const clean = value.split(";")[0].trim().toLowerCase();
	if (/^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,80}$/.test(clean)) {
		return clean;
	}
	return "application/octet-stream";
}

function attachmentBytes(
	content: ArrayBuffer | Uint8Array | string | undefined,
): Uint8Array {
	if (!content) {
		return new Uint8Array();
	}
	if (typeof content === "string") {
		return new TextEncoder().encode(content);
	}
	if (content instanceof Uint8Array) {
		return content;
	}
	return new Uint8Array(content);
}

function shouldPost(att: Attachment, bytes: Uint8Array): boolean {
	if (bytes.byteLength === 0) {
		return false;
	}
	if ((att.disposition || "").toLowerCase() === "attachment") {
		return true;
	}
	const name = (att.filename || "").toLowerCase();
	return (
		name.endsWith(".pdf") ||
		name.endsWith(".txt") ||
		name.endsWith(".doc") ||
		name.endsWith(".docx") ||
		name.endsWith(".rtf")
	);
}

async function readRaw(message: ForwardableEmailMessage): Promise<Uint8Array> {
	const response = new Response(message.raw);
	return new Uint8Array(await response.arrayBuffer());
}

export async function handleEmail(
	message: ForwardableEmailMessage,
	env: MailEnv,
	post: AttachmentPoster = fetch,
): Promise<void> {
	const local = logToken(recipientLocal(message.to));
	const secret = (env.AFWERX_MAIL_SECRET || "").trim();
	const url = (env.SITE_INGEST_URL || "").trim();
	if (!secret || !url) {
		logLine({ local, error: "not-configured" });
		return;
	}

	let parsed: Email;
	try {
		const raw = await readRaw(message);
		parsed = await new PostalMime().parse(raw);
	} catch (err) {
		const name = err instanceof Error ? err.name : "Error";
		logLine({ local, error: name });
		return;
	}

	const subject = headerToken(parsed.subject || "", 200);
	const messageId = headerToken(parsed.messageId || "", 200);
	const attachments = parsed.attachments || [];
	if (attachments.length === 0) {
		logLine({ local, attachments: 0 });
		return;
	}

	for (const att of attachments) {
		const bytes = attachmentBytes(att.content);
		if (!shouldPost(att, bytes)) {
			continue;
		}
		if (bytes.byteLength > POST_BYTES) {
			logLine({ local, error: "too-large", bytes: bytes.byteLength });
			continue;
		}
		const filename = headerToken(att.filename || "attachment", 180);
		try {
			const response = await post(url, {
				method: "POST",
				body: bytes,
				headers: {
					"Content-Type": "application/octet-stream",
					"X-Afwerx-Secret": secret,
					"X-Afwerx-Local": local,
					"X-Afwerx-Filename": filename,
					"X-Afwerx-Mime": mimeToken(att.mimeType || ""),
					"X-Afwerx-Subject": subject,
					"X-Afwerx-Message-Id": messageId,
				},
			});
			if (!response.ok) {
				logLine({ local, error: "post", status: response.status, bytes: bytes.byteLength });
				continue;
			}
			logLine({ local, posted: 1, status: response.status, bytes: bytes.byteLength });
		} catch (err) {
			const name = err instanceof Error ? err.name : "Error";
			logLine({ local, error: name, bytes: bytes.byteLength });
		}
	}
}

export default {
	// Matching static files are normally served before the Worker runs. This
	// fallback also exposes the setup page through service bindings and tests.
	async fetch(request, env) {
		if (new URL(request.url).pathname === "/") {
			return renderSetupPage(request, env);
		}
		return env.ASSETS.fetch(request);
	},
	email(message, env) {
		return handleEmail(message, env);
	},
} satisfies ExportedHandler<Env>;
