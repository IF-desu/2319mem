// 导入 .docx：解析成 Markdown 返回给编辑台
export const prerender = false;

import type { APIRoute } from "astro";
import { isAuthed, json, msg } from "../../lib/admin";
import { docxToMarkdown } from "../../lib/docx";

const MAX_BYTES = 25 * 1024 * 1024;

export const POST: APIRoute = async ({ request }) => {
	if (!(await isAuthed(request))) return json({ ok: false, error: "未登录" }, 401);

	try {
		if (!request.headers.get("content-type")?.includes("application/octet-stream")) {
			return json({ ok: false, error: "请以二进制方式上传 .docx 文件" }, 415);
		}

		const bytes = new Uint8Array(await request.arrayBuffer());
		if (bytes.length === 0) return json({ ok: false, error: "文件是空的" }, 400);
		if (bytes.length > MAX_BYTES) {
			return json({ ok: false, error: "文件太大，上限 25MB" }, 413);
		}
		// ZIP 魔数：PK；旧版 .doc 是 OLE（D0 CF 11 E0）
		if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
			const isOldDoc = bytes[0] === 0xd0 && bytes[1] === 0xcf;
			return json(
				{
					ok: false,
					error: isOldDoc
						? "这是旧版 .doc，请在 Word 里「另存为」.docx 再传"
						: "这不是有效的 .docx 文件",
				},
				400,
			);
		}

		const result = await docxToMarkdown(bytes);
		return json({
			ok: true,
			title: result.title,
			markdown: result.markdown,
			paragraphs: result.paragraphs,
		});
	} catch (err) {
		return json({ ok: false, error: msg(err) }, 500);
	}
};
