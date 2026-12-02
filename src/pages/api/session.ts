// 登录 / 退出 / 查询登录状态
export const prerender = false;

import type { APIRoute } from "astro";
import {
	checkPassword,
	clearCookie,
	isAuthed,
	json,
	msg,
	sessionCookie,
	sessionToken,
} from "../../lib/admin";

export const GET: APIRoute = async ({ request }) => {
	return json({ ok: true, authed: await isAuthed(request) });
};

export const POST: APIRoute = async ({ request }) => {
	try {
		const body = (await request.json()) as { password?: string };
		const password = String(body?.password ?? "");
		if (!(await checkPassword(password))) {
			return json({ ok: false, error: "密码不正确" }, 401);
		}
		const token = await sessionToken();
		return json({ ok: true }, 200, { "set-cookie": sessionCookie(token, request.url) });
	} catch (err) {
		return json({ ok: false, error: msg(err) }, 500);
	}
};

export const DELETE: APIRoute = async () => {
	return json({ ok: true }, 200, { "set-cookie": clearCookie() });
};
