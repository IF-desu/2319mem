// 上传 / 替换整篇 Word 原件，文件放在 public/uploads/
export const prerender = false;

import type { APIRoute } from "astro";
import { BRANCH, b64FromBytes, gh, ghError, isAuthed, json, msg } from "../../lib/admin";

const MAX_BYTES = 25 * 1024 * 1024;

export const POST: APIRoute = async ({ request }) => {
	if (!(await isAuthed(request))) return json({ ok: false, error: "未登录" }, 401);

	try {
		const bytes = new Uint8Array(await request.arrayBuffer());
		if (bytes.length === 0) return json({ ok: false, error: "文件是空的" }, 400);
		if (bytes.length > MAX_BYTES) return json({ ok: false, error: "文件太大，上限 25MB" }, 413);
		if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
			return json({ ok: false, error: "这不是 .docx 文件（旧版 .doc 请先另存为 .docx）" }, 400);
		}

		// x-target：替换已有附件（保持同一个文件名，文章里的链接不变）
		const target = (request.headers.get("x-target") ?? "").trim();
		let file: string;

		if (target) {
			const matched = /^\/uploads\/([A-Za-z0-9._-]+\.docx)$/.exec(target);
			if (!matched) return json({ ok: false, error: "附件路径不合法" }, 400);
			file = matched[1];
		} else {
			const rawName = decodeURIComponent(request.headers.get("x-filename") ?? "doc.docx");
			const ascii = rawName
				.replace(/\.docx$/i, "")
				.replace(/[^A-Za-z0-9._-]+/g, "-")
				.replace(/^[-.]+|[-.]+$/g, "")
				.slice(0, 50);
			const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
			file = `${ascii || "doc"}-${stamp}.docx`;
		}

		const path = `public/uploads/${file}`;
		const url = `contents/${encodeURI(path)}`;
		const branch = BRANCH();

		// 覆盖已有文件时必须带 sha
		const head = await gh(`${url}?ref=${encodeURIComponent(branch)}`);
		let sha: string | undefined;
		if (head.ok) {
			sha = ((await head.json()) as { sha: string }).sha;
		} else if (head.status !== 404) {
			throw new Error(await ghError(head));
		}
		if (target && !sha) {
			return json({ ok: false, error: "要替换的附件不存在，请改用「上传 Word」" }, 404);
		}

		const put = await gh(url, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				message: `${sha ? "替换" : "上传"} Word 原件：${file}`,
				content: b64FromBytes(bytes),
				branch,
				...(sha ? { sha } : {}),
			}),
		});
		if (!put.ok) throw new Error(await ghError(put));

		return json({ ok: true, path: `/uploads/${file}`, replaced: !!sha, bytes: bytes.length });
	} catch (err) {
		return json({ ok: false, error: msg(err) }, 500);
	}
};
