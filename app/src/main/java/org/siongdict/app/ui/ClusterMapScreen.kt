package org.siongdict.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.siongdict.app.analysis.ClusterAnalysisResult
import org.siongdict.app.analysis.ProvinceShape
import org.siongdict.app.data.MapAssets
import org.siongdict.app.ui.theme.SiongTheme

/**
 * 「在地圖展示」全屏页：把聚类结果摊到二维地图上（研究 → 聚類分析 → 在地圖展示）。
 *
 * 底圖是離線簡化的省級輪廓（assets/maps/provinces.json），在 IO 线程异步载入，
 * 加载期间显示柔和进度条，避免解析地图 JSON 阻塞主线程；站点按 info 表的經緯度定位，
 * 泰森多邊形用類別色淡填，直觀看出各類別在地理上的勢力範圍。
 * 返回鍵由上層 [ClusterAnalysisScreen] 接管（先退出地圖頁，再退出聚類頁）。
 */
@Composable
internal fun ClusterMapScreen(
    state: ClusterUiState,
    result: ClusterAnalysisResult,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    var shapes by remember { mutableStateOf<List<ProvinceShape>?>(null) }
    var loadingShapes by remember { mutableStateOf(true) }
    LaunchedEffect(context) {
        val loaded = withContext(Dispatchers.IO) { MapAssets.load(context) }
        shapes = loaded
        loadingShapes = false
    }
    var showLabels by remember(result) { mutableStateOf(true) }
    var showVoronoi by remember(result) { mutableStateOf(true) }
    var selectedLang by remember(result) { mutableStateOf<String?>(null) }

    val presentation = remember(state.partition, result, selectedLang) {
        presentClusters(result, state.partition, selectedLang)
    }
    val sites = presentation.sites
    val clusterColors = remember(presentation) { presentation.clusterColors.map { Color(it) } }
    val cardBorder = SiongTheme.colors.cardBorder

    Surface(
        color = MaterialTheme.colorScheme.background,
        modifier = Modifier
            .fillMaxSize()
            .testTag("cluster_map_screen")
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.systemBars)
        ) {
            // 顶栏：与主界面、聚类分析页统一的朱砂／深松烟语义底色。
            Surface(
                color = SiongTheme.colors.headerContainer,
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
                        text = disp("地圖展示"),
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        color = SiongTheme.colors.headerContent,
                        modifier = Modifier.weight(1f)
                    )
                    if (loadingShapes) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            color = SiongTheme.colors.headerContent,
                            strokeWidth = 2.dp
                        )
                    }
                    TextButton(
                        onClick = onClose,
                        modifier = Modifier.testTag("cluster_map_close")
                    ) {
                        Text(
                            text = disp("關閉"),
                            style = MaterialTheme.typography.labelLarge,
                            color = SiongTheme.colors.headerContent
                        )
                    }
                }
            }

            // 图层控制条：紧凑胶囊工具条，置于地图上方。
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                contentAlignment = Alignment.Center
            ) {
                Surface(
                    shape = RoundedCornerShape(50),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, cardBorder)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text(
                                text = disp("標籤"),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            Switch(
                                checked = showLabels,
                                onCheckedChange = { showLabels = it },
                                modifier = Modifier.testTag("map_labels_switch")
                            )
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text(
                                text = disp("多邊形"),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            Switch(
                                checked = showVoronoi,
                                onCheckedChange = { showVoronoi = it },
                                modifier = Modifier.testTag("map_voronoi_switch")
                            )
                        }
                    }
                }
            }

            // 地图画布卡片：加载中显示进度条，加载完成后绘制底图、多边形与站点。
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .padding(horizontal = 12.dp)
            ) {
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = SiongTheme.colors.canvasBackground,
                    border = BorderStroke(1.dp, cardBorder),
                    modifier = Modifier.fillMaxSize()
                ) {
                    val loadedShapes = shapes
                    when {
                        loadingShapes || loadedShapes == null -> Box(
                            modifier = Modifier.fillMaxSize(),
                            contentAlignment = Alignment.Center
                        ) {
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                LinearProgressIndicator(
                                    color = MaterialTheme.colorScheme.primary,
                                    trackColor = MaterialTheme.colorScheme.surfaceVariant,
                                    modifier = Modifier
                                        .width(160.dp)
                                        .clip(RoundedCornerShape(50))
                                )
                                Text(
                                    text = disp("正在載入離線底圖…"),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        sites.isEmpty() -> Box(
                            modifier = Modifier.fillMaxSize(),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = disp("沒有可定位的方言點（info 表缺少經緯度）。"),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(20.dp)
                            )
                        }
                        else -> GeoMapView(
                            sites = sites,
                            shapes = loadedShapes,
                            clusterColors = clusterColors,
                            selectedLang = selectedLang,
                            showLabels = showLabels,
                            showVoronoi = showVoronoi,
                            onSelect = { selectedLang = it },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
                if (!loadingShapes && shapes?.isEmpty() == true) {
                    Surface(
                        shape = RoundedCornerShape(50),
                        color = SiongTheme.colors.warningContainer,
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = 10.dp)
                    ) {
                        Text(
                            text = disp("底圖資產缺失，僅顯示站點位置。"),
                            style = MaterialTheme.typography.labelSmall,
                            color = SiongTheme.colors.warningContent,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            // 底部图例／选中站点卡片：未选中展示紧凑图例，选中后高亮详情并一键取消。
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, cardBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    val selection = presentation.selection
                    if (selection != null) {
                        val clusterIndex = presentation.clusterOf[selection.lang] ?: 0
                        val stripeColor = Color(paletteColor(clusterIndex))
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
                                    .padding(vertical = 4.dp)
                                    .clip(RoundedCornerShape(50))
                                    .background(stripeColor)
                            )
                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(horizontal = 12.dp),
                                verticalArrangement = Arrangement.spacedBy(2.dp)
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
                            }
                            TextButton(onClick = { selectedLang = null }) {
                                Text(
                                    text = disp("取消選取"),
                                    style = MaterialTheme.typography.labelMedium
                                )
                            }
                        }
                    } else {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = disp("聚類圖例"),
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                            Text(
                                text = disp("輕點節點查看方言點"),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        if (presentation.legend.isNotEmpty()) {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                itemsIndexed(
                                    presentation.legend,
                                    key = { _, item -> item.clusterIndex }
                                ) { _, item ->
                                    val color = Color(item.color)
                                    Surface(
                                        shape = RoundedCornerShape(50),
                                        color = color.copy(alpha = 0.14f),
                                        border = BorderStroke(1.dp, color.copy(alpha = 0.45f))
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .size(9.dp)
                                                    .clip(CircleShape)
                                                    .background(color)
                                            )
                                            Text(
                                                text = disp(item.label),
                                                style = MaterialTheme.typography.labelMedium,
                                                color = MaterialTheme.colorScheme.onSurface
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(10.dp))
        }
    }
}
