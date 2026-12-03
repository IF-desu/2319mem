// .docx → Markdown（零依赖：手写 ZIP 解析 + DecompressionStream 解压 + 简单 XML 提取）
// 只取文字与标题层级，图片/表格会尽量保留成文字行。

const HEADING_TO_DEPTH: Record<string, number> = {
	Heading1: 2,
	Heading2: 3,
	Heading3: 4,
	Heading4: 5,
	Heading5: 6,
	Heading6: 6,
	Title: 2,
	Subtitle: 3,
};

function u16(view: DataView, offset: number): number {
	return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number): number {
	return view.getUint32(offset, true);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 从 ZIP 里取出指定文件（docx 就是个 zip） */
async function readZipEntry(bytes: Uint8Array, want: string): Promise<Uint8Array | null> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	// 从尾部找 EOCD（0x06054b50）
	let eocd = -1;
	const lowest = Math.max(0, bytes.length - 66000);
	for (let i = bytes.length - 22; i >= lowest; i--) {
		if (u32(view, i) === 0x06054b50) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) throw new Error("不是有效的 .docx（ZIP 结构损坏）");

	const count = u16(view, eocd + 10);
	let offset = u32(view, eocd + 16);

	for (let i = 0; i < count; i++) {
		if (offset + 46 > bytes.length || u32(view, offset) !== 0x02014b50) break;
		const method = u16(view, offset + 10);
		const compressedSize = u32(view, offset + 20);
		const nameLen = u16(view, offset + 28);
		const extraLen = u16(view, offset + 30);
		const commentLen = u16(view, offset + 32);
		const localOffset = u32(view, offset + 42);
		const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLen));

		if (name === want) {
			const localNameLen = u16(view, localOffset + 26);
			const localExtraLen = u16(view, localOffset + 28);
			const start = localOffset + 30 + localNameLen + localExtraLen;
			const raw = bytes.subarray(start, start + compressedSize);
			if (method === 0) return raw;
			if (method === 8) return await inflateRaw(raw);
			throw new Error("文件使用了不支持的压缩方式");
		}
		offset += 46 + nameLen + extraLen + commentLen;
	}
	return null;
}

function decodeXml(text: string): string {
	return text
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
		.replace(/&amp;/g, "&");
}

/** 提取一个 <w:p> 里的可见文字 */
function paragraphText(paragraph: string): string {
	let out = "";
	const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(paragraph))) {
		const token = match[0];
		if (token.startsWith("<w:tab")) out += "\t";
		else if (token.startsWith("<w:br")) out += "\n";
		else out += decodeXml(match[1]);
	}
	return out.replace(/[ \t\u00a0]+$/g, "");
}

function headingDepth(paragraph: string): number {
	const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(paragraph)?.[1] ?? "";
	if (HEADING_TO_DEPTH[style]) return HEADING_TO_DEPTH[style];

	const outline = /<w:outlineLvl\s+w:val="(\d+)"/.exec(paragraph)?.[1];
	if (outline !== undefined) return Math.min(6, Number(outline) + 2);

	return 0;
}

export type DocxResult = {
	/** 文档里第一个标题（没有就取第一段） */
	title: string;
	markdown: string;
	paragraphs: number;
};

/** 从 word/numbering.xml 读出 numId → 是否有序列表 */
async function readNumbering(bytes: Uint8Array): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	const xmlBytes = await readZipEntry(bytes, "word/numbering.xml");
	if (!xmlBytes) return map;

	const xml = new TextDecoder("utf-8").decode(xmlBytes);
	const abstracts = new Map<string, string>();
	for (const chunk of xml.split(/<w:abstractNum[\s>]/).slice(1)) {
		const id = /w:abstractNumId="(\d+)"/.exec(chunk)?.[1];
		const fmt = /<w:numFmt\s+w:val="([^"]+)"/.exec(chunk)?.[1];
		if (id && fmt) abstracts.set(id, fmt);
	}
	for (const chunk of xml.split(/<w:num[\s>]/).slice(1)) {
		const numId = /w:numId="(\d+)"/.exec(chunk)?.[1];
		const abstractId = /<w:abstractNumId\s+w:val="(\d+)"/.exec(chunk)?.[1];
		if (numId && abstractId && abstracts.has(abstractId)) {
			map.set(numId, abstracts.get(abstractId) as string);
		}
	}
	return map;
}

export async function docxToMarkdown(bytes: Uint8Array): Promise<DocxResult> {
	const xmlBytes = await readZipEntry(bytes, "word/document.xml");
	if (!xmlBytes) throw new Error("这个文件里没有 word/document.xml，可能不是 Word 文档");

	const numbering = await readNumbering(bytes);

	// 去掉命名空间前缀干扰：w:p 保留即可
	const xml = new TextDecoder("utf-8").decode(xmlBytes);
	const chunks = xml.split(/<w:p[\s>]/).slice(1);

	const blocks: string[] = [];
	let title = "";
	let count = 0;

	for (const chunk of chunks) {
		const end = chunk.indexOf("</w:p>");
		const paragraph = end >= 0 ? chunk.slice(0, end) : chunk;

		let text = paragraphText(paragraph);
		if (!text.trim()) continue;

		const depth = headingDepth(paragraph);
		const numId = /<w:numId\s+w:val="(\d+)"\/>/.exec(paragraph)?.[1];
		const styleName = /<w:pStyle\s+w:val="([^"]+)"/.exec(paragraph)?.[1] ?? "";
		const hasNumbering = /<w:numPr[\s>]/.test(paragraph);

		if (depth > 0) {
			text = `${"#".repeat(depth)} ${text.trim()}`;
			if (!title) title = text.replace(/^#+\s*/, "").trim();
		} else if (numId && numbering.has(numId)) {
			const ordered = numbering.get(numId) !== "bullet";
			text = `${ordered ? "1." : "-"} ${text.trim()}`;
		} else if (hasNumbering || /List/i.test(styleName)) {
			const ordered = /Number/i.test(styleName);
			text = `${ordered ? "1." : "-"} ${text.trim()}`;
		} else {
			text = text.trim();
			// 中文段落之间不需要额外空格；英文行尾连字符换行的地方补空格
			if (!title) title = text.length > 40 ? text.slice(0, 40) : text;
		}

		blocks.push(text);
		count++;
	}

	if (!blocks.length) throw new Error("文档里没有读到文字（可能是扫描件图片或空文档）");

	// 连续的列表项之间只换行，其余段落之间空一行
	let markdown = "";
	for (let i = 0; i < blocks.length; i++) {
		const current = blocks[i];
		const prev = i > 0 ? blocks[i - 1] : "";
		const isItem = /^(- |1\. )/.test(current);
		const prevItem = /^(- |1\. )/.test(prev);
		markdown += (i === 0 ? "" : isItem && prevItem ? "\n" : "\n\n") + current;
	}

	return { title, markdown: `${markdown}\n`, paragraphs: count };
}
