package org.siongdict.app.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.siongdict.app.BuildConfig
import org.siongdict.app.data.AppInfo
import org.siongdict.app.data.UpdateChecker
import org.siongdict.app.data.UpdateSource
import org.siongdict.app.ui.components.MarkdownDocument
import org.siongdict.app.ui.components.SiongDialogShell
import org.siongdict.app.ui.components.SiongPillBadge
import org.siongdict.app.ui.theme.SiongTheme

/**
 * 「關於」面板：高频显示与更新设置前置，更新纪录与使用说明用 Markdown 卡片渲染，
 * 資料庫維護（重置資料庫）降到底部并采用温和警示色。
 * 说明内容直接读 assets 里的两份文档，与仓库根目录的文件来自同一次构建拷贝。
 */
@Composable
internal fun InfoDialog(
    viewModel: SearchViewModel,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val displayPreferences = LocalDisplayPreferences.current
    var showResetConfirm by remember { mutableStateOf(false) }
    val currentVersion = remember { AppInfo.versionName(context) }

    val latestChangelog = remember {
        try {
            val text = context.assets.open("CHANGELOG.md").bufferedReader().use { it.readText() }
            extractLatestChangelog(text)
        } catch (e: Exception) {
            ""
        }
    }
    val readmeText = remember {
        try {
            context.assets.open("README.md").bufferedReader().use { it.readText() }
        } catch (e: Exception) {
            ""
        }
    }

    if (showResetConfirm) {
        AlertDialog(
            onDismissRequest = { showResetConfirm = false },
            containerColor = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(24.dp),
            title = { Text(disp("重置資料庫")) },
            text = { Text(disp("將清除快取並從應用內重新載入資料庫，解決更新後的資料不一致問題。")) },
            confirmButton = {
                TextButton(onClick = {
                    showResetConfirm = false
                    viewModel.resetDatabases()
                    onDismiss()
                }) { Text(disp("重置")) }
            },
            dismissButton = {
                TextButton(onClick = { showResetConfirm = false }) { Text(disp("取消")) }
            }
        )
        return
    }

    val cardBorder = SiongTheme.colors.cardBorder
    val dividerColor = MaterialTheme.colorScheme.outlineVariant

    SiongDialogShell(
        title = "關於",
        subtitle = "版本 $currentVersion",
        onDismiss = onDismiss,
        modifier = Modifier.fillMaxHeight(0.86f),
        actions = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier.testTag("info_close")
            ) { Text(disp("關閉")) }
        }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // ① 高频设置：護眼模式、簡體渲染、檢查更新前置到首屏分组卡片。
            SectionLabel("顯示與更新")
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, cardBorder),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    // 護眼模式：默认关闭；开启后界面与弹窗都换成古籍暖纸底色。
                    ToggleSettingRow(
                        title = "護眼模式",
                        subtitle = "暖色紙面底色，減輕長時間閱讀疲勞",
                        checked = displayPreferences.eyeCareEnabled,
                        onCheckedChange = { displayPreferences.setEyeCare(it) },
                        switchModifier = Modifier.testTag("eye_care_switch")
                    )
                    HorizontalDivider(
                        color = dividerColor,
                        modifier = Modifier.padding(horizontal = 14.dp)
                    )
                    // 「渲染為簡體中文 (Beta)」：只影響顯示，不改資料也不改檢索。
                    ToggleSettingRow(
                        title = "渲染為簡體中文 (Beta)",
                        subtitle = "僅轉換介面與註釋顯示，不改動資料與檢索",
                        checked = displayPreferences.renderSimplifiedEnabled,
                        onCheckedChange = { displayPreferences.setRenderSimplified(it) }
                    )
                    HorizontalDivider(
                        color = dividerColor,
                        modifier = Modifier.padding(horizontal = 14.dp)
                    )
                    // 檢查更新：启动时已自动查过一次，这里可手动重试；有新版本时点按打开 Release 页。
                    UpdateRow(currentVersion = currentVersion)
                }
            }

            // ② 文档区：使用 MarkdownDocument 渲染，彻底消除满屏 Markdown 源码符号。
            if (latestChangelog.isNotBlank()) {
                SectionLabel("更新紀錄")
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, cardBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(modifier = Modifier.fillMaxWidth().padding(14.dp)) {
                        MarkdownDocument(latestChangelog)
                    }
                }
            }

            SectionLabel("使用說明")
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, cardBorder),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(14.dp)) {
                    MarkdownDocument(readmeText)
                }
            }

            // ③ 底部資料庫維護：温和警示色，点击后弹出确认对话框。
            SectionLabel("資料庫維護")
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.35f)),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .clickable { showResetConfirm = true }
                        .heightIn(min = 56.dp)
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Delete,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.error,
                        modifier = Modifier.size(20.dp)
                    )
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        Text(
                            text = disp("重置資料庫"),
                            style = MaterialTheme.typography.bodyLarge,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.error
                        )
                        Text(
                            text = disp("清除快取並從應用內重新載入資料庫"),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }

            Text(
                text = "${disp("授權")}：${BuildConfig.LICENSE_NAME} (${BuildConfig.LICENSE_ID})",
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 4.dp, bottom = 4.dp)
            )
        }
    }
}

/** 分组小标题：主色小字，给出清晰的信息层级。 */
@Composable
private fun SectionLabel(text: String) {
    Text(
        text = disp(text),
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 4.dp)
    )
}

/**
 * 开关设置行：整行 [toggleable] 承担点击与无障碍语义，[Switch] 传 `onCheckedChange = null`
 * 只反映状态，避免行与开关各触发一次导致双切换。
 */
@Composable
private fun ToggleSettingRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    switchModifier: Modifier = Modifier
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange)
            .heightIn(min = 56.dp)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                text = disp(title),
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface
            )
            Text(
                text = disp(subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = null,
            modifier = switchModifier
        )
    }
}

/**
 * 「檢查更新」一行：状态文案由 [UpdateStatus] 派生，点按的行为随状态变化。
 * 首次查询在 MainActivity 启动时发起；这里负责手动重试与打开 Release 页。
 */
@Composable
private fun UpdateRow(currentVersion: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val updateStatus = LocalUpdateStatus.current
    val result = updateStatus.result
    val checking = updateStatus.checking
    val hasUpdate = updateStatus.hasUpdate(currentVersion)
    val failed = result?.error != null

    val status = when {
        checking -> "正在檢查更新…"
        failed -> "檢查失敗：${result?.error}（點按重試）"
        hasUpdate -> "發現新版本 ${result?.latestTag}（點按查看）"
        result?.latestTag != null -> "已是最新版本"
        else -> "點按檢查是否有新版本"
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .clickable(enabled = !checking) {
                val tag = result?.latestTag
                if (hasUpdate && tag != null) {
                    openReleasePage(context, tag, result.source)
                } else {
                    scope.launch { updateStatus.refresh(currentVersion) }
                }
            }
            .testTag("info_update_row")
            .heightIn(min = 56.dp)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        if (checking) {
            CircularProgressIndicator(
                modifier = Modifier.size(18.dp),
                strokeWidth = 2.dp
            )
        } else {
            Icon(
                imageVector = Icons.Default.Refresh,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(20.dp)
            )
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = disp("檢查更新"),
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface
                )
                if (hasUpdate && !checking) {
                    SiongPillBadge(
                        text = "有新版本",
                        containerColor = SiongTheme.colors.warningContainer,
                        contentColor = SiongTheme.colors.warningContent
                    )
                }
            }
            Text(
                text = disp(status),
                style = MaterialTheme.typography.bodySmall,
                color = if (failed) MaterialTheme.colorScheme.error
                else MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        if (hasUpdate && !checking) {
            Text(
                text = disp("查看"),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary
            )
        }
    }
}

/**
 * 用系统浏览器打开对应 tag 的 Release 页；站点由 [source] 决定（GitHub 主、Gitee 备），
 * 没有浏览器时静默失败（不影响面板其它操作）。
 */
private fun openReleasePage(context: Context, tag: String, source: UpdateSource) {
    try {
        context.startActivity(
            Intent(
                Intent.ACTION_VIEW,
                Uri.parse(UpdateChecker.releaseUrl(tag, source))
            )
        )
    } catch (e: Exception) {
        Log.w("InfoDialog", "無法開啟 Release 頁面", e)
    }
}

/** Return the first "### version" section of the changelog (header line included). */
private fun extractLatestChangelog(changelog: String): String {
    val lines = changelog.lines()
    val first = lines.indexOfFirst { it.startsWith("### ") }
    if (first == -1) return changelog
    val rest = lines.drop(first)
    val next = rest.indexOfFirst { it.startsWith("### ") }
    val section = if (next == -1) rest else rest.subList(0, next)
    return section.joinToString("\n").trim()
}
