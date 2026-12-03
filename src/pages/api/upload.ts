// 上传 / 替换 Word 原件或封面图
// docx → public/uploads/ ，图片 → public/images/
export const prerender = false;

import type { APIRoute } from "astro";
import { BRANCH, b64FromBytes, gh, ghError, isAuthed, json, msg } from "../../lib/admin";

const MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_EXTS = ["jpg", "jpeg", "png", "webp", "gif", "avif"];
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

function extOf(name: string): string {
	return (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? "").toLowerCase();
}

function isDocx(bytes: Uint8Array): boolean {
	return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function isImage(bytes: Uint8Array, ext: string): boolean {
	if (ext === "jpg" || ext === "jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
	if (ext === "png") return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e;
	if (ext === "gif") return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
	if (ext === "webp") {
		return (
			bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
			bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
		);
	}
	if (ext === "avif") return bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
	return false;
}

export const POST: APIRoute = async ({ request }) => {
	if (!(await isAuthed(request))) return json({ ok: false, error: "未登录" }, 401);

	try {
		const bytes = new Uint8Array(await request.arrayBuffer());
		if (bytes.length === 0) return json({ ok: false, error: "文件是空的" }, 400);
		if (bytes.length > MAX_BYTES) return json({ ok: false, error: "文件太大，上限 25MB" }, 413);

		const rawName = decodeURIComponent(request.headers.get("x-filename") ?? "");
		const target = (request.headers.get("x-target") ?? "").trim();

		let file: string;
		let dir: "uploads" | "images";

		if (target) {
			// 替换已有附件：保持原路径
			const matched = /^\/(uploads|images)\/([A-Za-z0-9._-]+)$/.exec(target);
			if (!matched) return json({ ok: false, error: "附件路径不合法" }, 400);
			dir = matched[1] as "uploads" | "images";
			file = matched[2];
			if (!SAFE_NAME.test(file)) return json({ ok: false, error: "附件路径不合法" }, 400);
		} else {
			const ext = extOf(rawName);
			const isDoc = ext === "docx";
			const isImg = IMAGE_EXTS.includes(ext);
			if (!isDoc && !isImg) {
				return json({ ok: false, error: "只支持 .docx 或 jpg / png / webp / gif / avif 图片" }, 400);
			}
			if (isDoc && !isDocx(bytes)) {
				return json({ ok: false, error: "这不是 .docx 文件（旧版 .doc 请先另存为 .docx）" }, 400);
			}
			if (isImg && !isImage(bytes, ext)) {
				return json({ ok: false, error: "图片内容与扩展名不一致，换一张试试" }, 400);
			}
			dir = isDoc ? "uploads" : "images";
			const ascii = rawName
				.replace(/\.[A-Za-z0-9]+$/, "")
				.replace(/[^A-Za-z0-9._-]+/g, "-")
				.replace(/^[-.]+|[-.]+$/g, "")
				.slice(0, 50);
			const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
			file = `${ascii || (isDoc ? "doc" : "img")}-${stamp}.${ext}`;
		}

		const path = `public/${dir}/${file}`;
		const url = `contents/${encodeURI(path)}`;
		const branch = BRANCH();

		const head = await gh(`${url}?ref=${encodeURIComponent(branch)}`);
		let sha: string | undefined;
		if (head.ok) {
			sha = ((await head.json()) as { sha: string }).sha;
		} else if (head.status !== 404) {
			throw new Error(await ghError(head));
		}
		if (target && !sha) {
			return json({ ok: false, error: "要替换的文件不存在，请改用「上传」" }, 404);
		}

		const put = await gh(url, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				message: `${sha ? "替换" : "上传"}${dir === "uploads" ? " Word 原件" : "封面图"}：${file}`,
				content: b64FromBytes(bytes),
				branch,
				...(sha ? { sha } : {}),
			}),
		});
		if (!put.ok) throw new Error(await ghError(put));

		return json({
			ok: true,
			path: `/${dir}/${file}`,
			replaced: !!sha,
			bytes: bytes.length,
			kind: dir === "uploads" ? "docx" : "image",
		});
	} catch (err) {
		return json({ ok: false, error: msg(err) }, 500);
	}
};
