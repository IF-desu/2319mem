// 上传整篇 Word 原件到 public/uploads/，正文按原排版渲染时会用到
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

		const rawName = decodeURIComponent(request.headers.get("x-filename") ?? "doc.docx");
		const ascii = rawName
			.replace(/\.docx$/i, "")
			.replace(/[^A-Za-z0-9._-]+/g, "-")
			.replace(/^[-.]+|[-.]+$/g, "")
			.slice(0, 50);
		const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
		const file = `${ascii || "doc"}-${stamp}.docx`;
		const path = `public/uploads/${file}`;

		const put = await gh(`contents/${encodeURI(path)}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				message: `上传 Word 原件：${file}`,
				content: b64FromBytes(bytes),
				branch: BRANCH(),
			}),
		});
		if (!put.ok) throw new Error(await ghError(put));

		return json({ ok: true, path: `/uploads/${file}`, bytes: bytes.length });
	} catch (err) {
		return json({ ok: false, error: msg(err) }, 500);
	}
};
