package com.jarvis.phone

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.util.zip.ZipInputStream

/**
 * What read_file makes of a file's bytes (PhonePlugin.readFile): its text, or why there is
 * none. Decoded strictly: `String(bytes)` never fails, it turns a PDF or a photo into
 * replacement characters that read as a file's contents. Pure, so the JVM tests hold it.
 */
object FileText {
    const val MAX_BYTES = 200_000
    /** A DOCX/XLSX file itself; its inflated XML parts are capped separately below. */
    const val MAX_OFFICE_BYTES = 10 * 1024 * 1024
    private const val MAX_PART_BYTES = 20 * 1024 * 1024
    private const val MAX_EXTRACTED_CHARS = 200_000

    /** [text] when it could be read; otherwise [problem] says why, for the user. */
    data class Read(val text: String?, val problem: String = "")

    fun read(name: String, input: InputStream): Read {
        val lower = name.lowercase()
        if (lower.endsWith(".docx") || lower.endsWith(".xlsx")) {
            val bytes = upTo(MAX_OFFICE_BYTES + 1, input)
            if (bytes.size > MAX_OFFICE_BYTES) {
                return Read(null, "That document is too large to read here (over 10 MB).")
            }
            val text = officeText(lower.endsWith(".docx"), bytes)
            return text?.let { Read(it.take(MAX_EXTRACTED_CHARS)) } ?: Read(
                null,
                "“$name” couldn't be read as a Word/Excel document: it may be damaged or password-protected.",
            )
        }
        val bytes = upTo(MAX_BYTES + 1, input)
        return when {
            // Before the size: most PDFs are past it, and a smaller one wouldn't read either.
            starts(bytes, '%'.code, 'P'.code, 'D'.code, 'F'.code, '-'.code) -> Read(
                null,
                "“$name” is a PDF, and I can't read PDFs from your folder. Attach it in the chat with the " +
                    "paperclip and ask there (that needs a Gemini or Vertex AI key).",
            )
            bytes.size > MAX_BYTES -> Read(null, "That file is too large to read here (over ${MAX_BYTES / 1000} KB).")
            else -> text(bytes)?.let { Read(it) } ?: Read(
                null,
                "“$name” isn't text I can read: it may be a photo or another binary file, " +
                    "or text saved in an old encoding (saving it again as UTF-8 fixes that).",
            )
        }
    }

    /** UTF-8, or UTF-16 that says so (Windows Notepad's); null when it's neither. */
    private fun text(bytes: ByteArray): String? {
        val (charset, mark) = when {
            starts(bytes, 0xEF, 0xBB, 0xBF) -> Charsets.UTF_8 to 3
            starts(bytes, 0xFF, 0xFE) -> Charsets.UTF_16LE to 2
            starts(bytes, 0xFE, 0xFF) -> Charsets.UTF_16BE to 2
            else -> Charsets.UTF_8 to 0
        }
        // Text never holds a NUL; a binary file that happens to decode nearly always does.
        return decode(bytes, mark, charset)?.takeIf { '\u0000' !in it }
    }

    /** A new decoder reports what it can't read instead of replacing it. */
    private fun decode(bytes: ByteArray, from: Int, charset: Charset): String? = try {
        charset.newDecoder().decode(ByteBuffer.wrap(bytes, from, bytes.size - from)).toString()
    } catch (_: CharacterCodingException) {
        null
    }


    /** A DOCX/XLSX file's words: both are ZIP archives of XML. Only the parts that
     *  hold words are opened, each capped while inflating, so a crafted archive can't
     *  expand without bound. Macros and embedded objects are never read or run. The
     *  chat attachment path has the same reader in TypeScript (`documents.ts`). */
    private fun officeText(docx: Boolean, bytes: ByteArray): String? {
        return try {
            val wanted = if (docx) {
                setOf("word/document.xml", "word/footnotes.xml", "word/endnotes.xml")
            } else {
                null // every xl/ part the sheet reader below names
            }
            val parts = mutableMapOf<String, String>()
            var spent = 0
            ZipInputStream(bytes.inputStream()).use { zip ->
                var entry = zip.nextEntry
                var entries = 0
                while (entry != null) {
                    if (++entries > 2_000) return null
                    val take = if (docx) entry.name in wanted!! else
                        entry.name == "xl/workbook.xml" || entry.name == "xl/sharedStrings.xml" ||
                            entry.name == "xl/_rels/workbook.xml.rels" ||
                            Regex("""xl/worksheets/sheet\d+\.xml""").matches(entry.name)
                    if (take && !entry.isDirectory) {
                        val part = upTo(MAX_PART_BYTES + 1, zip)
                        spent += part.size
                        if (part.size > MAX_PART_BYTES || spent > 2 * MAX_PART_BYTES) return null
                        parts[entry.name] = String(part, Charsets.UTF_8)
                    }
                    entry = zip.nextEntry
                }
            }
            val text = if (docx) {
                val main = parts["word/document.xml"] ?: return null
                listOfNotNull(main, parts["word/footnotes.xml"], parts["word/endnotes.xml"])
                    .flatMap { xml ->
                        Regex("""<(?:\w+:)?p(?:\s[^>]*)?>([\s\S]*?)</(?:\w+:)?p>""")
                            .findAll(xml).map { runs(it.groupValues[1]) }
                    }
                    .joinToString("\n").replace(Regex("\n{3,}"), "\n\n").trim()
            } else {
                xlsxText(parts) ?: return null
            }
            text.ifEmpty { null }
        } catch (_: Exception) {
            null
        }
    }

    private fun xlsxText(parts: Map<String, String>): String? {
        val workbook = parts["xl/workbook.xml"] ?: return null
        val rels = parts["xl/_rels/workbook.xml.rels"] ?: ""
        val targetById = Regex("""<Relationship\b[^>]*>""").findAll(rels).mapNotNull { rel ->
            val id = attr(rel.value, "Id")
            var target = attr(rel.value, "Target").removePrefix("/")
            if (target.isNotEmpty() && !target.startsWith("xl/")) target = "xl/$target"
            if (id.isEmpty() || target.isEmpty()) null else id to target
        }.toMap()
        val shared = parts["xl/sharedStrings.xml"]?.let { xml ->
            Regex("""<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)</(?:\w+:)?si>""")
                .findAll(xml).map { runs(it.groupValues[1]) }.toList()
        } ?: emptyList()
        val sheets = mutableListOf<String>()
        var fallback = 1
        for (sheet in Regex("""<(?:\w+:)?sheet\b[^>]*>""").findAll(workbook)) {
            val name = attr(sheet.value, "name").ifEmpty { "Sheet$fallback" }
            val path = targetById[attr(sheet.value, "r:id")] ?: "xl/worksheets/sheet$fallback.xml"
            fallback++
            val xml = parts[path] ?: continue
            sheets += "## $name\n" + sheetRows(xml, shared)
        }
        return sheets.joinToString("\n\n").trim().ifEmpty { null }
    }

    private fun sheetRows(xml: String, shared: List<String>): String =
        Regex("""<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)</(?:\w+:)?row>""").findAll(xml)
            .mapNotNull { row ->
                val cells = mutableListOf<String>()
                val cellRe = Regex(
                    """<(?:\w+:)?c(\s[^>]*)?>([\s\S]*?)</(?:\w+:)?c>|<(?:\w+:)?c(\s[^>]*)?/>""",
                )
                for (cell in cellRe.findAll(row.groupValues[1])) {
                    val attrs = cell.groupValues[1].ifEmpty { cell.groupValues[3] }
                    val body = cell.groupValues[2]
                    val value = Regex("""<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)</(?:\w+:)?v>""")
                        .find(body)?.groupValues?.get(1)
                    val text = when (attr(attrs, "t")) {
                        "s" -> value?.toIntOrNull()?.let { shared.getOrNull(it) } ?: ""
                        "inlineStr" -> runs(body)
                        "b" -> if (value == "1") "TRUE" else "FALSE"
                        else -> value?.let { xmlText(it) } ?: ""
                    }
                    val col = columnOf(attr(attrs, "r"))
                    if (col >= 0) while (cells.size < col) cells += ""
                    cells += text.replace(Regex("[\t\r\n]+"), " ")
                }
                if (cells.any { it.isNotEmpty() }) cells.joinToString("\t").trimEnd('\t') else null
            }
            .joinToString("\n")

    private fun columnOf(ref: String): Int {
        var col = 0
        for (ch in ref) {
            if (ch !in 'A'..'Z') break
            col = col * 26 + (ch - 'A' + 1)
        }
        return col - 1
    }

    private fun attr(tag: String, name: String): String =
        Regex("""\b${Regex.escape(name)}="([^"]*)"""").find(tag)
            ?.let { xmlText(it.groupValues[1]) } ?: ""

    /** The words inside every <…:t> run of an XML fragment, in order. */
    private fun runs(xml: String): String {
        val out = StringBuilder()
        val re = Regex("""<(?:\w+:)?(t|tab|br|cr)(?:\s[^>]*)?(?:/>|>([\s\S]*?)</(?:\w+:)?\1>)""")
        for (m in re.findAll(xml)) {
            when (m.groupValues[1]) {
                "t" -> out.append(xmlText(m.groupValues[2]))
                "tab" -> out.append('\t')
                else -> out.append('\n')
            }
        }
        return out.toString()
    }

    private fun xmlText(xml: String): String =
        xml.replace(Regex("""<!\[CDATA\[([\s\S]*?)\]\]>"""), "$1")
            .replace(Regex("""&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);""")) { m ->
                val body = m.groupValues[1]
                when {
                    body.startsWith("#x") -> body.drop(2).toIntOrNull(16)
                        ?.let { String(Character.toChars(it)) } ?: m.value
                    body.startsWith("#") -> body.drop(1).toIntOrNull()
                        ?.let { String(Character.toChars(it)) } ?: m.value
                    else -> mapOf(
                        "amp" to "&", "lt" to "<", "gt" to ">",
                        "quot" to "\"", "apos" to "'", "nbsp" to " ",
                    )[body] ?: m.value
                }
            }

    private fun starts(bytes: ByteArray, vararg head: Int): Boolean =
        bytes.size >= head.size && head.indices.all { bytes[it] == head[it].toByte() }

    private fun upTo(max: Int, input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8_192)
        while (out.size() < max) {
            val n = input.read(buffer, 0, minOf(buffer.size, max - out.size()))
            if (n < 0) break
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }
}
