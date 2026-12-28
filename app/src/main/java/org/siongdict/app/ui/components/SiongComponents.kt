package org.siongdict.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import org.siongdict.app.ui.disp
import org.siongdict.app.ui.theme.SiongTheme

/**
 * 统一弹窗外壳：高圆角纸面、细描边、标题栏 + 可选副标题 + 右侧操作槽 + 分隔线 + 内容槽。
 *
 * 所有弹窗共用同一套语言：标题栏横向 20dp、纵向 14dp，正文由调用方自行编排。
 */
@Composable
internal fun SiongDialogShell(
    title: String,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable ColumnScope.() -> Unit
) {
    Dialog(onDismissRequest = onDismiss) {
        Surface(
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, SiongTheme.colors.cardBorder),
            tonalElevation = 0.dp,
            shadowElevation = 8.dp,
            modifier = modifier.fillMaxWidth(0.95f)
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = disp(title),
                            style = MaterialTheme.typography.titleLarge,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        if (!subtitle.isNullOrBlank()) {
                            Text(
                                text = disp(subtitle),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        content = actions
                    )
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    content = content
                )
            }
        }
    }
}

/**
 * 居中空态／引导态／错误态：柔和圆形图标底盘 + 主标题 + 可选副标题。
 */
@Composable
internal fun SiongEmptyState(
    title: String,
    subtitle: String? = null,
    isError: Boolean = false,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier.padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Box(
            modifier = Modifier
                .size(64.dp)
                .clip(CircleShape)
                .background(
                    if (isError) MaterialTheme.colorScheme.errorContainer
                    else MaterialTheme.colorScheme.surfaceContainerHigh
                ),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = if (isError) Icons.Default.Warning else Icons.Default.Search,
                contentDescription = null,
                tint = if (isError) MaterialTheme.colorScheme.error
                else MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(28.dp)
            )
        }
        Text(
            text = disp(title),
            style = MaterialTheme.typography.titleMedium,
            color = if (isError) MaterialTheme.colorScheme.error
            else MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center
        )
        if (!subtitle.isNullOrBlank()) {
            Text(
                text = disp(subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center
            )
        }
    }
}

/** 胶囊微标签：方言点数、版本号、同源词数量、筛选状态等统一使用。 */
@Composable
internal fun SiongPillBadge(
    text: String,
    containerColor: Color = SiongTheme.colors.badgeContainer,
    contentColor: Color = SiongTheme.colors.badgeContent,
    modifier: Modifier = Modifier
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(containerColor)
            .padding(horizontal = 10.dp, vertical = 3.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = disp(text),
            style = MaterialTheme.typography.labelSmall,
            color = contentColor,
            maxLines = 1
        )
    }
}

/** 轻量 Markdown 渲染块类型（只为把行解析与渲染分开，纯私有实现）。 */
private enum class MdBlockKind { PARAGRAPH, HEADING_1, HEADING_2, HEADING_3, BULLET, CODE }

private data class MdBlock(
    val kind: MdBlockKind,
    val text: String,
    val indentLevel: Int = 0
)

private fun parseMarkdownBlocks(markdown: String): List<MdBlock> {
    val blocks = mutableListOf<MdBlock>()
    var inCodeBlock = false
    for (rawLine in markdown.lines()) {
        val trimmed = rawLine.trimStart()
        if (trimmed.startsWith("```")) {
            inCodeBlock = !inCodeBlock
            continue
        }
        if (inCodeBlock) {
            blocks += MdBlock(MdBlockKind.CODE, rawLine)
            continue
        }
        if (rawLine.isBlank()) continue
        val indent = ((rawLine.length - trimmed.length) / 2).coerceAtLeast(0)
        when {
            trimmed == "---" || trimmed == "***" || trimmed == "___" -> blocks += MdBlock(MdBlockKind.BULLET, "---")
            trimmed.startsWith("### ") -> blocks += MdBlock(MdBlockKind.HEADING_3, trimmed.removePrefix("### ").trim())
            trimmed.startsWith("## ") -> blocks += MdBlock(MdBlockKind.HEADING_2, trimmed.removePrefix("## ").trim())
            trimmed.startsWith("# ") -> blocks += MdBlock(MdBlockKind.HEADING_1, trimmed.removePrefix("# ").trim())
            trimmed.startsWith("- ") || trimmed.startsWith("* ") ->
                blocks += MdBlock(MdBlockKind.BULLET, trimmed.drop(2).trim(), indent)
            else -> blocks += MdBlock(MdBlockKind.PARAGRAPH, trimmed, indent)
        }
    }
    return blocks
}

/** 行内 Markdown：解析 `**粗体**` 与 `` `代码` ``，其余原样显示（经 disp 渲染）。 */
@Composable
private fun inlineMarkdown(text: String): AnnotatedString {
    val source = disp(text)
    val codeColor = MaterialTheme.colorScheme.primary
    val codeBackground = SiongTheme.colors.badgeContainer
    return remember(source, codeColor, codeBackground) {
        buildAnnotatedString {
            var i = 0
            while (i < source.length) {
                if (source.startsWith("**", i)) {
                    val end = source.indexOf("**", i + 2)
                    if (end > i + 2) {
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                            append(source.substring(i + 2, end))
                        }
                        i = end + 2
                        continue
                    }
                }
                if (source[i] == '`') {
                    val end = source.indexOf('`', i + 1)
                    if (end > i + 1) {
                        withStyle(
                            SpanStyle(
                                fontFamily = FontFamily.Monospace,
                                color = codeColor,
                                background = codeBackground
                            )
                        ) {
                            append(source.substring(i + 1, end))
                        }
                        i = end + 1
                        continue
                    }
                }
                append(source[i])
                i++
            }
        }
    }
}

/**
 * 轻量纯 Compose Markdown 渲染器（用于「關於」面板的 CHANGELOG 与 README）。
 *
 * 支持 `#`/`##`/`###` 标题、`-`/`*` 列表项、`---` 分隔线、代码块，
 * 以及行内 `**粗体**` 与 `` `代码` ``，彻底告别裸 `#` 与 `**` 符号。
 */
@Composable
internal fun MarkdownDocument(markdown: String, modifier: Modifier = Modifier) {
    val blocks = remember(markdown) { parseMarkdownBlocks(markdown) }
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        blocks.forEach { block ->
            when (block.kind) {
                MdBlockKind.HEADING_1 -> Text(
                    text = inlineMarkdown(block.text),
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.padding(top = 4.dp)
                )
                MdBlockKind.HEADING_2 -> Text(
                    text = inlineMarkdown(block.text),
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.padding(top = 4.dp)
                )
                MdBlockKind.HEADING_3 -> Text(
                    text = inlineMarkdown(block.text),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(top = 2.dp)
                )
                MdBlockKind.BULLET -> {
                    if (block.text == "---") {
                        HorizontalDivider(
                            color = MaterialTheme.colorScheme.outlineVariant,
                            modifier = Modifier.padding(vertical = 6.dp)
                        )
                    } else {
                        Row(
                            modifier = Modifier.padding(start = (block.indentLevel * 12).dp),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text(
                                text = "•",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.primary
                            )
                            Text(
                                text = inlineMarkdown(block.text),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                                lineHeight = 21.sp
                            )
                        }
                    }
                }
                MdBlockKind.CODE -> Text(
                    text = block.text,
                    style = MaterialTheme.typography.bodySmall.copy(
                        fontFamily = FontFamily.Monospace,
                        fontSize = 12.sp
                    ),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(MaterialTheme.colorScheme.surfaceContainerLow)
                        .padding(horizontal = 10.dp, vertical = 6.dp)
                )
                MdBlockKind.PARAGRAPH -> Text(
                    text = inlineMarkdown(block.text),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    lineHeight = 21.sp,
                    modifier = Modifier.padding(start = (block.indentLevel * 12).dp)
                )
            }
        }
    }
}
