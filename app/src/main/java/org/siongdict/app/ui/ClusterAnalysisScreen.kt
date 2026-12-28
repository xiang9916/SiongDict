package org.siongdict.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.siongdict.app.analysis.ClusterAnalysisResult
import org.siongdict.app.ui.components.SiongEmptyState
import org.siongdict.app.ui.components.SiongPillBadge
import org.siongdict.app.ui.theme.SiongTheme
import kotlin.math.roundToInt

/**
 * 「聚類分析」全屏页（研究入口）：参数调节 + 三维力导向散点图 + 选中点详情。
 *
 * 全屏而非对话框：画布需要尽量大的触控区域，且返回键应与「關閉」一致地退出。
 * 页面只负责展示与转发交互；聚类、连线与代际守卫都在 [SearchViewModel] 里完成。
 * - 分類數滑桿只切换分区（[SearchViewModel.setClusterCount]），不重算；
 * - 最小義項數滑桿在松手时才提交（[SearchViewModel.setMinTags]），拖动期间只改本地草稿，
 *   避免每动一格就重算一次全量聚类。
 */
@Composable
internal fun ClusterAnalysisScreen(
    state: ClusterUiState,
    onDismiss: () -> Unit,
    onClusterCount: (Int?) -> Unit,
    onMinTags: (Int) -> Unit,
    onSelectPoint: (String?) -> Unit
) {
    // 「在地圖展示」是下一层界面：返回键先退出地图页，再退出聚类页。
    var showMap by remember(state.result) { mutableStateOf(false) }
    if (showMap && state.result != null) {
        BackHandler(onBack = { showMap = false })
        ClusterMapScreen(
            state = state,
            result = state.result,
            onClose = { showMap = false }
        )
        return
    }
    // 全屏页没有 Dialog 的返回键处理，这里显式接管：返回键 = 關閉。
    BackHandler(onBack = onDismiss)
    val result = state.result
    Surface(
        color = MaterialTheme.colorScheme.background,
        modifier = Modifier
            .fillMaxSize()
            .testTag("cluster_screen")
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.systemBars)
        ) {
            if (result != null) {
                // 结果就绪后整页（顶栏 + 正文）置于同一滚动容器，顶栏操作按钮可被测试滚动定位。
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                ) {
                    ClusterHeader(
                        loading = state.loading,
                        showMapAction = true,
                        onOpenMap = { showMap = true },
                        onDismiss = onDismiss
                    )
                    ClusterAnalysisBody(
                        state = state,
                        result = result,
                        onClusterCount = onClusterCount,
                        onMinTags = onMinTags,
                        onSelectPoint = onSelectPoint
                    )
                }
            } else {
                ClusterHeader(
                    loading = state.loading,
                    showMapAction = false,
                    onOpenMap = {},
                    onDismiss = onDismiss
                )
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    when {
                        state.error != null -> SiongEmptyState(
                            title = "聚類分析失敗",
                            subtitle = state.error,
                            isError = true
                        )
                        state.loading -> Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            CircularProgressIndicator()
                            Text(
                                text = disp("正在讀取同源詞資料並計算聚類…"),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        else -> SiongEmptyState(
                            title = "暫無資料",
                            subtitle = "尚未載入同源詞資料。"
                        )
                    }
                }
            }
        }
    }
}

/** 顶栏：朱砂／深松烟语义底色，右侧紧凑放置「在地圖展示」与「關閉」。 */
@Composable
private fun ClusterHeader(
    loading: Boolean,
    showMapAction: Boolean,
    onOpenMap: () -> Unit,
    onDismiss: () -> Unit
) {
    val headerContainer = SiongTheme.colors.headerContainer
    val headerContent = SiongTheme.colors.headerContent
    Surface(
        color = headerContainer,
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = disp("聚類分析"),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = headerContent,
                modifier = Modifier.weight(1f)
            )
            if (loading) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    color = headerContent,
                    strokeWidth = 2.dp
                )
            }
            if (showMapAction) {
                Row(
                    modifier = Modifier
                        .heightIn(min = 40.dp)
                        .clip(RoundedCornerShape(50))
                        .background(headerContent.copy(alpha = 0.16f))
                        .clickable(onClick = onOpenMap)
                        .padding(horizontal = 12.dp)
                        .testTag("cluster_map_open"),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = disp("在地圖展示"),
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = headerContent
                    )
                }
            }
            TextButton(
                onClick = onDismiss,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                modifier = Modifier.testTag("cluster_close")
            ) {
                Text(
                    text = disp("關閉"),
                    style = MaterialTheme.typography.labelLarge,
                    color = headerContent
                )
            }
        }
    }
}

/** 页面主体：指标 → 参数 → 画布 → 选中点 → 类别图例 → 可折叠说明。 */
@Composable
private fun ClusterAnalysisBody(
    state: ClusterUiState,
    result: ClusterAnalysisResult,
    onClusterCount: (Int?) -> Unit,
    onMinTags: (Int) -> Unit,
    onSelectPoint: (String?) -> Unit
) {
    val maxK = state.maxK
    val optimalK = result.optimalK
    var showLabels by remember(result) { mutableStateOf(true) }
    val presentation = remember(result, state.partition, state.selectedLang) {
        presentClusters(result, state.partition, state.selectedLang)
    }
    val cardBorder = SiongTheme.colors.cardBorder

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // ① 分群质量指标卡片（仅一行：「模組度 X · 輪廓係數 Y」）
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, cardBorder),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Text(
                    text = disp("分群品質"),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Text(
                    text = disp(presentation.summary.line),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface
                )
            }
        }
        presentation.summary.sparseHint?.let { hint ->
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = SiongTheme.colors.warningContainer,
                border = BorderStroke(1.dp, SiongTheme.colors.warningContent.copy(alpha = 0.25f)),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Warning,
                        contentDescription = null,
                        tint = SiongTheme.colors.warningContent,
                        modifier = Modifier.size(18.dp)
                    )
                    Text(
                        text = disp(hint),
                        style = MaterialTheme.typography.bodySmall,
                        color = SiongTheme.colors.warningContent
                    )
                }
            }
        }

        // ② 参数控制卡片：分類數 + 最小義項數，统一胶囊数值徽标与主题滑桿。
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, cardBorder),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = disp("參數調整"),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary
                )
                ClusterCountControl(
                    selectedK = state.selectedK,
                    optimalK = optimalK,
                    maxK = maxK,
                    onClusterCount = onClusterCount
                )
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                MinTagsControl(
                    minTags = state.minTags,
                    maxMinTags = state.maxMinTags,
                    onMinTags = onMinTags
                )
            }
        }

        // ③ 画布区：圆角画布容器 + 底部半透明操作提示。
        if (result.points.isEmpty()) {
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = SiongTheme.colors.canvasBackground,
                border = BorderStroke(1.dp, cardBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(220.dp)
            ) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        // 0 可见点通常是方言筛选把全部点排除了，这里给出可操作的解释
                        text = disp(
                            if (result.visibleDialects == 0) {
                                "目前篩選下沒有可分析的方言點"
                            } else {
                                "沒有可顯示的方言點"
                            }
                        ),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = disp("顯示名稱"),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface
                )
                Switch(checked = showLabels, onCheckedChange = { showLabels = it })
            }
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = SiongTheme.colors.canvasBackground,
                border = BorderStroke(1.dp, cardBorder),
                modifier = Modifier.fillMaxWidth()
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(360.dp)
                ) {
                    ClusterMap(
                        result = result,
                        partition = state.partition,
                        edges = state.edges,
                        selectedLang = state.selectedLang,
                        highlightedCluster = state.highlightedCluster,
                        showLabels = showLabels,
                        onSelect = onSelectPoint,
                        modifier = Modifier.fillMaxSize()
                    )
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = 10.dp)
                            .clip(RoundedCornerShape(50))
                            .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.82f))
                            .padding(horizontal = 12.dp, vertical = 5.dp)
                    ) {
                        Text(
                            text = disp("單指旋轉 · 雙指縮放 · 雙擊復位"),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }

        // ④ 选中点详情卡片：左侧类别色竖条 + 点位/分区 + 指标 + 取消提示。
        val selection = presentation.selection
        if (selection != null) {
            val stripeColor = presentation.clusterOf[selection.lang]
                ?.let { Color(paletteColor(it)) }
                ?: SiongTheme.colors.selectionRing
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, cardBorder),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(IntrinsicSize.Min),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .width(4.dp)
                            .fillMaxHeight()
                            .padding(vertical = 10.dp)
                            .clip(RoundedCornerShape(50))
                            .background(stripeColor)
                    )
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        Text(
                            text = disp(selection.titleLine),
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = disp(selection.metricLine),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = disp(selection.optionLine),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }

        // ⑤ 类别图例：圆润胶囊，选中态描边与底色高亮。
        when {
            presentation.legend.isNotEmpty() -> LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(presentation.legend, key = { it.clusterIndex }) { item ->
                    ClusterChip(
                        item = item,
                        highlighted = state.highlightedCluster == item.clusterIndex
                    )
                }
            }
            result.points.size >= 3 -> Text(
                text = disp("方言點不足或相似度不足，無法形成 ${maxK} 個以上的分群。"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        // ⑥ 演算法与解读说明：默认收起，点击展开分条说明。
        AlgorithmNotesCard()
    }
}

/** 可折叠的演算法说明卡片：默认收起以减轻首屏阅读压力。 */
@Composable
private fun AlgorithmNotesCard() {
    var expanded by remember { mutableStateOf(false) }
    val borderColor = SiongTheme.colors.cardBorder
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, borderColor),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { expanded = !expanded }
                    .heightIn(min = 48.dp)
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = disp("演算法與解讀說明"),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f)
                )
                Icon(
                    imageVector = if (expanded) Icons.Default.KeyboardArrowUp
                    else Icons.Default.KeyboardArrowDown,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(20.dp)
                )
            }
            if (expanded) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Column(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    val notes = listOf(
                        "相似度按共同義項計分：共享同源詞組 +1、無共享 −1，範圍 −1..1。",
                        "畫布是三維力導向排版後的透視投影：單指拖動旋轉視角、雙指捏合縮放並平移、雙擊復原。",
                        "「自動」分群在 UPGMA 各 k 與 Louvain 多解析度的候選分區裡，取「各叢集都夠大且輪廓係數最高」者；分類數滑桿只切換候選分區、不重算。",
                        "節點顏色為音典顏色，虛線凸包與色塊為聚類類別，連線為每個方言點前 2 條正相似邊。"
                    )
                    notes.forEach { note ->
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = "•",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.primary
                            )
                            Text(
                                text = disp(note),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }
        }
    }
}

/** 「分類數」控件：滑桿切換分區，另给一个「自動」按鈕回到 optimalK。 */
@Composable
private fun ClusterCountControl(
    selectedK: Int?,
    optimalK: Int,
    maxK: Int,
    onClusterCount: (Int?) -> Unit
) {
    if (maxK < 3) {
        Text(
            text = disp("分類數：方言點不足（需要至少 3 個可比較的方言點）"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        return
    }
    val automatic = selectedK == null
    val currentK = (selectedK ?: optimalK).coerceIn(2, maxK)
    val sliderValue = currentK.toFloat()
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Text(
            text = disp("分類數"),
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f)
        )
        SiongPillBadge(
            text = if (automatic) "自動 · K = $optimalK" else "K = $currentK"
        )
        if (!automatic) {
            TextButton(
                onClick = { onClusterCount(null) },
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                modifier = Modifier.heightIn(min = 32.dp)
            ) {
                Text(
                    text = disp("自動"),
                    style = MaterialTheme.typography.labelMedium
                )
            }
        }
    }
    Slider(
        value = sliderValue,
        onValueChange = { onClusterCount(it.roundToInt()) },
        valueRange = 2f..maxK.toFloat(),
        steps = (maxK - 3).coerceAtLeast(0),
        modifier = Modifier.fillMaxWidth()
    )
}

/** 「最小義項數」控件：拖动只改本地草稿，松手才提交。 */
@Composable
private fun MinTagsControl(
    minTags: Int,
    maxMinTags: Int,
    onMinTags: (Int) -> Unit
) {
    // 上限由快照算出、恒 ≥ 当前 minTags；这里再兜底一次，保证滑桿范围永远包含当前值。
    val upper = maxMinTags.coerceAtLeast(minTags).coerceAtLeast(1)
    if (upper < 2) {
        Text(
            text = disp("最小義項數：所有方言點義項數相同（${minTags}）"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        return
    }
    var draft by remember(minTags, upper) { mutableFloatStateOf(minTags.toFloat()) }
    val draftValue = draft.roundToInt().coerceIn(1, upper)
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = disp("最小義項數"),
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f)
            )
            SiongPillBadge(text = "$draftValue")
        }
        Text(
            text = disp("過濾義項過少的方言點"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
    Slider(
        value = draftValue.toFloat(),
        onValueChange = { draft = it },
        onValueChangeFinished = {
            val next = draft.roundToInt().coerceIn(1, upper)
            if (next != minTags) onMinTags(next)
        },
        valueRange = 1f..upper.toFloat(),
        steps = (upper - 2).coerceAtLeast(0),
        modifier = Modifier.fillMaxWidth()
    )
}

/** 一个类别图例胶囊：调色盘色点 + 「第 n 類 · m 點」；选中点的类别会描边高亮。 */
@Composable
private fun ClusterChip(item: ClusterLegendItem, highlighted: Boolean) {
    val color = Color(item.color)
    val borderColor = if (highlighted) color else SiongTheme.colors.cardBorder
    Surface(
        shape = RoundedCornerShape(50),
        color = color.copy(alpha = if (highlighted) 0.26f else 0.12f),
        border = BorderStroke(if (highlighted) 1.5.dp else 1.dp, borderColor)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(9.dp)
                    .clip(RoundedCornerShape(50))
                    .background(color)
            )
            Text(
                text = disp(item.label),
                style = MaterialTheme.typography.labelMedium,
                fontWeight = if (highlighted) FontWeight.Bold else FontWeight.Normal,
                color = MaterialTheme.colorScheme.onSurface
            )
        }
    }
}
