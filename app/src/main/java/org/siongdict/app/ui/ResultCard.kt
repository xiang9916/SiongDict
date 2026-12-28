package org.siongdict.app.ui

import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.siongdict.app.data.CharGroup
import org.siongdict.app.data.CognateGroup
import org.siongdict.app.data.DialectEntry
import org.siongdict.app.ui.icons.SiongIcons
import org.siongdict.app.ui.theme.SiongTheme

/** 搜尋結果卡片：标题（字組或義項標籤）＋ 方言點數 ＋ 逐方言點读音。 */
@Composable
internal fun ResultCard(group: CharGroup) {
    val displayChars = cardTitle(group)
    val displayPreferences = LocalDisplayPreferences.current
    val isCognateCard = group.charsIsLabel
    var collapsed by rememberSaveable { mutableStateOf(false) }
    val cardBorder = SiongTheme.colors.cardBorder
    val badgeContainer = SiongTheme.colors.badgeContainer
    val badgeContent = SiongTheme.colors.badgeContent
    val dividerColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, cardBorder),
        tonalElevation = 0.dp,
        shadowElevation = 1.dp
    ) {
        SelectionContainer {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                // 标题行：字組／義項標籤 ＋（多于一个方言点时的）折叠胶囊按钮
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = displayChars,
                        fontSize = 24.sp,
                        lineHeight = 30.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f)
                    )
                    if (group.entries.size > 1) {
                        DisableSelection {
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(50))
                                    .background(badgeContainer)
                                    .clickable { collapsed = !collapsed }
                                    .heightIn(min = 44.dp)
                                    .padding(horizontal = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(2.dp)
                            ) {
                                Text(
                                    text = disp("${group.entries.size} 點"),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = badgeContent
                                )
                                Icon(
                                    imageVector = if (collapsed) Icons.Default.KeyboardArrowUp
                                    else Icons.Default.KeyboardArrowDown,
                                    contentDescription = null,
                                    tint = badgeContent,
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                        }
                    }
                }
                if (group.subtitle.isNotBlank()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = group.subtitle,
                            style = MaterialTheme.typography.labelMedium,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.weight(1f)
                        )
                        CopyButton(
                            toastText = if (isCognateCard) "已複製同源詞" else "已複製",
                            contentDescription = if (isCognateCard) "複製同源詞" else "複製"
                        ) { displayPreferences.display(buildCharGroupExportText(group)) }
                    }
                }

                if (!collapsed) {
                    group.entries.forEachIndexed { index, dialect ->
                        if (index > 0) {
                            HorizontalDivider(
                                color = dividerColor,
                                modifier = Modifier.padding(vertical = 4.dp)
                            )
                        }
                        DialectBlock(dialect)
                    }
                }
            }
        }
    }
}

@Composable
private fun DialectBlock(dialect: DialectEntry) {
    val displayPreferences = LocalDisplayPreferences.current
    var expanded by rememberSaveable { mutableStateOf(false) }
    val cognate = dialect.cognate
    val primary = MaterialTheme.colorScheme.primary
    val onSurfaceVariant = MaterialTheme.colorScheme.onSurfaceVariant
    val ipaColor = SiongTheme.colors.ipaText
    val badgeContainer = SiongTheme.colors.badgeContainer
    val badgeContent = SiongTheme.colors.badgeContent

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(2.dp)
    ) {
        // 方言名行（＋该点同源词展开胶囊）
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Box(
                modifier = Modifier
                    .width(3.dp)
                    .height(18.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(primary)
            )
            Text(
                text = disp(dialect.lang),
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = primary
            )
            if (cognate != null && cognate.members.size > 1) {
                Spacer(modifier = Modifier.weight(1f))
                DisableSelection {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(badgeContainer)
                            .clickable { expanded = !expanded }
                            .heightIn(min = 36.dp)
                            .padding(horizontal = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        Text(
                            text = disp("同源 ${cognate.members.size} 詞"),
                            style = MaterialTheme.typography.labelSmall,
                            color = badgeContent
                        )
                        Icon(
                            imageVector = if (expanded) Icons.Default.KeyboardArrowUp
                            else Icons.Default.KeyboardArrowDown,
                            contentDescription = null,
                            tint = badgeContent,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        }
        // 读音行：IPA 左、註釋右
        dialect.prons.forEach { p ->
            Text(
                text = buildAnnotatedString {
                    withStyle(
                        SpanStyle(
                            fontSize = 15.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.Medium,
                            letterSpacing = 0.2.sp,
                            color = ipaColor
                        )
                    ) {
                        append(p.ipa)
                    }
                    if (p.note.isNotBlank()) {
                        withStyle(
                            SpanStyle(
                                fontSize = 13.sp,
                                color = onSurfaceVariant
                            )
                        ) {
                            append("  ${displayPreferences.display(p.note)}")
                        }
                    }
                },
                lineHeight = 22.sp,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 11.dp, top = 2.dp, bottom = 2.dp)
            )
            LineGap()
        }
        // 同源词展开
        if (expanded && cognate != null) {
            CognateExpand(cognate, dialect.lang)
        }
    }
}

@Composable
private fun CognateExpand(group: CognateGroup, currentLang: String) {
    val displayPreferences = LocalDisplayPreferences.current
    val primary = MaterialTheme.colorScheme.primary
    val onSurfaceVariant = MaterialTheme.colorScheme.onSurfaceVariant
    val onSurface = MaterialTheme.colorScheme.onSurface
    val cardBorder = SiongTheme.colors.cardBorder

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 11.dp, top = 4.dp, bottom = 2.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, cardBorder)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(IntrinsicSize.Min)
        ) {
            Box(
                modifier = Modifier
                    .width(3.dp)
                    .fillMaxHeight()
                    .background(primary)
            )
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    val headerText = if (group.semanticLabel.isNotBlank()) {
                        "${displayPreferences.display("義類：${group.semanticLabel}")} ${group.groupId}"
                    } else {
                        group.groupId
                    }
                    Text(
                        text = headerText,
                        fontSize = 12.sp,
                        color = primary,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f)
                    )
                    CopyButton(
                        toastText = "已複製同源詞",
                        contentDescription = "複製同源詞"
                    ) { displayPreferences.display(buildCognateExportText(group)) }
                }
                LineGap()
                group.members.forEach { m ->
                    val isCurrent = m.lang == currentLang
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            text = disp(m.lang),
                            fontSize = 12.sp,
                            lineHeight = 16.sp,
                            color = if (isCurrent) primary else onSurfaceVariant,
                            fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.Normal,
                            modifier = Modifier.weight(1f)
                        )
                        Text(
                            text = m.ipa,
                            fontSize = 13.sp,
                            fontFamily = FontFamily.Monospace,
                            color = if (isCurrent) onSurface else onSurfaceVariant
                        )
                    }
                    LineGap()
                }
            }
        }
    }
}

/**
 * Zero-height newline: participates in text selection so copied text keeps line breaks between rows.
 * 加上 clearAndSetSemantics，避免 TalkBack 朗读这些辅助空行。
 */
@Composable
private fun LineGap() {
    Text(
        text = "\n",
        modifier = Modifier
            .height(0.dp)
            .clipToBounds()
            .clearAndSetSemantics {}
    )
}

/** Small copy button: copies the text built by [buildText] and shows a toast. */
@Composable
private fun CopyButton(
    toastText: String,
    contentDescription: String,
    buildText: () -> String
) {
    val context = LocalContext.current
    val displayPreferences = LocalDisplayPreferences.current
    val clipboardManager = LocalClipboardManager.current
    val tint = MaterialTheme.colorScheme.primary
    DisableSelection {
        IconButton(
            onClick = {
                clipboardManager.setText(AnnotatedString(buildText()))
                Toast.makeText(context, displayPreferences.display(toastText), Toast.LENGTH_SHORT).show()
            },
            modifier = Modifier.size(40.dp)
        ) {
            Icon(
                SiongIcons.ContentCopy,
                contentDescription = contentDescription,
                modifier = Modifier.size(18.dp),
                tint = tint
            )
        }
    }
}
