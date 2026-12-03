// 2319mem 编辑台 —— 公共工具（只在 Worker 里 跑）
import { env } from "cloudflare:workers";

export const BLOG_DIR = "src/content/blog";
export const COOKIE_NAME = "mem_admin";
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 天

type EnvMap = Record<string, string | undefined>;

/** 从 Worker 运行时读环境变量 / Secret */
export const E = (key: string): string | undefined => (env as unknown as EnvMap)[key];
export const REPO = () => E("GITHUB_REPO") ?? "IF-desu/2319mem";
export const BRANCH = () => E("GITHUB_BRANCH") ?? "main";

export function msg(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export function json(data: unknown, status = 200, headers: HeadersInit = {}) {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			...headers,
		},
	});
}

/* ---------- 会话 ---------- */

async function sign(key: string, message: string): Promise<string> {
	const k = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(key),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message));
	return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 改密码后这个 token 自动失效，等于所有会话作废 */
export const sessionToken = () => sign(E("ADMIN_PASSWORD") ?? "", "2319mem:session:v1");

export async function checkPassword(input: string): Promise<boolean> {
	const password = E("ADMIN_PASSWORD") ?? "";
	if (!password || !input) return false;
	const [a, b] = await Promise.all([sign(input, "cmp"), sign(password, "cmp")]);
	return a === b;
}

function readCookie(req: Request, name: string): string | null {
	const header = req.headers.get("cookie") ?? "";
	for (const part of header.split(";")) {
		const i = part.indexOf("=");
		if (i < 0) continue;
		if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
	}
	return null;
}

export async function isAuthed(req: Request): Promise<boolean> {
	if (!E("ADMIN_PASSWORD")) return false;
	const got = readCookie(req, COOKIE_NAME);
	if (!got) return false;
	const want = await sessionToken();
	if (got.length !== want.length) return false;
	let diff = 0;
	for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
	return diff === 0;
}

export function sessionCookie(token: string, url: string): string {
	const secure = new URL(url).protocol === "https:" ? "; Secure" : "";
	return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}${secure}`;
}

export function clearCookie(): string {
	return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/* ---------- 编解码 ---------- */

export function b64encode(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin);
}

export function b64decode(b64: string): string {
	const bin = atob(b64.replace(/\s/g, ""));
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return new TextDecoder().decode(bytes);
}

/* ---------- GitHub ---------- */

export async function gh(path: string, init: RequestInit = {}): Promise<Response> {
	const token = E("GITHUB_TOKEN");
	if (!token) throw new Error("缺少 GITHUB_TOKEN，请先 wrangler secret put GITHUB_TOKEN");
	return fetch(`https://api.github.com/repos/${REPO()}/${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${token}`,
			accept: "application/vnd.github+json",
			"x-github-api-version": "2022-11-28",
			"user-agent": "2319mem-admin",
			...(init.headers as Record<string, string> | undefined),
		},
	});
}

export async function ghError(res: Response): Promise<string> {
	try {
		const data = (await res.json()) as { message?: string };
		return `GitHub ${res.status}${data.message ? "：" + data.message : ""}`;
	} catch {
		return `GitHub ${res.status}`;
	}
}

/* ---------- 文章 frontmatter ---------- */

export type PostFields = {
	file: string;
	title: string;
	description: string;
	pubDate: string;
	heroImage: string;
	docx: string;
	body: string;
};

export function parsePost(file: string, text: string): PostFields {
	const raw = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
	const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(raw);
	const data: Record<string, string> = {};
	let body = raw;

	if (match) {
		body = raw.slice(match[0].length);
		for (const line of match[1].split("\n")) {
			const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
			if (!kv) continue;
			let value = kv[2].trim();
			if (value.startsWith('"')) {
				try {
					value = JSON.parse(value) as string;
				} catch {
					value = value.replace(/^"|"$/g, "");
				}
			} else if (value.startsWith("'") && value.endsWith("'")) {
				value = value.slice(1, -1);
			}
			data[kv[1]] = value;
		}
	}

	return {
		file,
		title: data.title ?? "",
		description: data.description ?? "",
		pubDate: (data.pubDate ?? "").slice(0, 10),
		heroImage: data.heroImage ?? "",
		docx: data.docx ?? "",
		body: body.trim(),
	};
}

/** 生成带 frontmatter 的 Markdown，字段与你 src/content.config.ts 的 schema 对齐 */
export function buildMarkdown(p: {
	title: string;
	description: string;
	pubDate: string;
	heroImage?: string;
	docx?: string;
	body: string;
}): string {
	const lines = [
		"---",
		`title: ${JSON.stringify(p.title)}`,
		`description: ${JSON.stringify(p.description)}`,
		`pubDate: ${p.pubDate}`,
	];
	if (p.heroImage) lines.push(`heroImage: ${JSON.stringify(p.heroImage)}`);
	if (p.docx) lines.push(`docx: ${JSON.stringify(p.docx)}`);
	lines.push("---", "", p.body.replace(/\r\n/g, "\n").trim(), "");
	return lines.join("\n");
}

/** 二进制转 base64（分块，避免大文件把字符串拼爆） */
export function b64FromBytes(bytes: Uint8Array): string {
	let bin = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(bin);
}

/** 只允许 src/content/blog 下的安全文件名 */
export function normalizeFile(file: string): string {
	const name = String(file ?? "").trim();
	const ext = /\.mdx$/i.test(name) ? "mdx" : "md";
	const base = name.replace(/\.(md|mdx)$/i, "");
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(base)) {
		throw new Error("文件名只能用字母、数字、点、下划线、连字符（它会成为网址的一部分）");
	}
	return `${base}.${ext}`;
}
