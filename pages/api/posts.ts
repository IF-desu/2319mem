// 回忆录篇章的读取 / 保存 / 删除，直接写进 GitHub 仓库
export const prerender = false;

import type { APIRoute } from "astro";
import {
	BLOG_DIR,
	BRANCH,
	E,
	b64encode,
	buildMarkdown,
	gh,
	ghError,
	isAuthed,
	json,
	msg,
	normalizeFile,
	parsePost,
	REPO,
	type PostFields,
} from "../../lib/admin";

type GraphQLResponse = {
	data?: {
		repository?: {
			object?: {
				entries?: Array<{
					name: string;
					type: string;
					object?: { text?: string } | null;
				}>;
			} | null;
		} | null;
	};
	errors?: Array<{ message: string }>;
};

/** 一次 GraphQL 请求就把所有篇章（含正文）取回来，避免 N+1 请求撞 Workers 的子请求上限 */
async function listPosts(): Promise<PostFields[]> {
	const [owner, name] = REPO().split("/");
	const query = `query ($owner: String!, $name: String!, $expr: String!) {
		repository(owner: $owner, name: $name) {
			object(expression: $expr) {
				... on Tree {
					entries {
						name
						type
						object { ... on Blob { text } }
					}
				}
			}
		}
	}`;

	const res = await fetch("https://api.github.com/graphql", {
		method: "POST",
		headers: {
			authorization: `Bearer ${E("GITHUB_TOKEN") ?? ""}`,
			"content-type": "application/json",
			"user-agent": "2319mem-admin",
		},
		body: JSON.stringify({
			query,
			variables: { owner, name, expr: `${BRANCH()}:${BLOG_DIR}` },
		}),
	});

	if (!res.ok) throw new Error(`GitHub GraphQL ${res.status}`);

	const data = (await res.json()) as GraphQLResponse;
	if (data.errors?.length) throw new Error(data.errors[0].message);

	const entries = data.data?.repository?.object?.entries ?? [];
	return entries
		.filter(
			(e) => e.type === "blob" && /\.(md|mdx)$/i.test(e.name) && typeof e.object?.text === "string",
		)
		.map((e) => parsePost(e.name, e.object!.text as string))
		.sort((a, b) => (a.pubDate < b.pubDate ? 1 : -1));
}

export const GET: APIRoute = async ({ request }) => {
	if (!(await isAuthed(request))) return json({ ok: false, error: "未登录" }, 401);
	try {
		return json({ ok: true, posts: await listPosts() });
	} catch (err) {
		return json({ ok: false, error: msg(err) }, 500);
	}
};

export const POST: APIRoute = async ({ request }) => {
	if (!(await isAuthed(request))) return json({ ok: false, error: "未登录" }, 401);

	try {
		const input = (await request.json()) as Partial<PostFields> & { file?: string };
		const title = (input.title ?? "").trim();
		const description = (input.description ?? "").trim();
		const pubDate = (input.pubDate ?? "").slice(0, 10);
		if (!title || !pubDate) return json({ ok: false, error: "标题和日期是必填的" }, 400);

		const file = normalizeFile(input.file ?? `${pubDate}-${Date.now()}`);
		const markdown = buildMarkdown({
			title,
			description,
			pubDate,
			heroImage: (input.heroImage ?? "").trim() || undefined,
			docx: (input.docx ?? "").trim() || undefined,
			body: input.body ?? "",
		});

		const branch = BRANCH();
		const path = `${BLOG_DIR}/${file}`;
		const url = `contents/${encodeURI(path)}`;

		// 已存在就拿 sha（GitHub 更新文件必须带 sha）
		const head = await gh(`${url}?ref=${encodeURIComponent(branch)}`);
		let sha: string | undefined;
		if (head.ok) {
			sha = ((await head.json()) as { sha: string }).sha;
		} else if (head.status !== 404) {
			throw new Error(await ghError(head));
		}

		const put = await gh(url, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				message: `${sha ? "更新" : "新增"}篇章：${file}`,
				content: b64encode(markdown),
				branch,
				...(sha ? { sha } : {}),
			}),
		});
		if (!put.ok) throw new Error(await ghError(put));

		const out = (await put.json()) as { commit?: { sha?: string } };
		return json({ ok: true, file, commit: out.commit?.sha ?? null });
	} catch (err) {
		return json({ ok: false, error: msg(err) }, 500);
	}
};

export const DELETE: APIRoute = async ({ request }) => {
	if (!(await isAuthed(request))) return json({ ok: false, error: "未登录" }, 401);

	try {
		const input = (await request.json()) as { file?: string };
		const file = normalizeFile(input.file ?? "");
		const branch = BRANCH();
		const path = `${BLOG_DIR}/${file}`;
		const url = `contents/${encodeURI(path)}`;

		const head = await gh(`${url}?ref=${encodeURIComponent(branch)}`);
		if (head.status === 404) return json({ ok: false, error: "这篇已经不存在了" }, 404);
		if (!head.ok) throw new Error(await ghError(head));
		const sha = ((await head.json()) as { sha: string }).sha;

		const del = await gh(url, {
			method: "DELETE",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ message: `删除篇章：${file}`, sha, branch }),
		});
		if (!del.ok) throw new Error(await ghError(del));

		return json({ ok: true, file });
	} catch (err) {
		return json({ ok: false, error: msg(err) }, 500);
	}
};
