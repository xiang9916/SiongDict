package org.siongdict.app.ui

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.TriStateCheckbox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.siongdict.app.data.CharGroup
import org.siongdict.app.data.SearchMode
import org.siongdict.app.ui.components.SiongDialogShell
import org.siongdict.app.ui.components.SiongEmptyState
import org.siongdict.app.ui.components.SiongPillBadge
import org.siongdict.app.ui.icons.SiongIcons
import org.siongdict.app.ui.theme.SiongTheme

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchScreen(viewModel: SearchViewModel) {
    val uiState by viewModel.uiState.collectAsState()
    val clusterState by viewModel.clusterState.collectAsState()
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var showInfoDialog by remember { mutableStateOf(false) }
    var showFilterDialog by remember { mutableStateOf(false) }
    var showResearchDialog by remember { mutableStateOf(false) }

    // 聚类分析是全屏页，不套 Dialog：进入后整页替换检索界面，返回键与「關閉」都走 onDismiss。
    if (clusterState.visible) {
        ClusterAnalysisScreen(
            state = clusterState,
            onDismiss = viewModel::closeClusterAnalysis,
            onClusterCount = viewModel::setClusterCount,
            onMinTags = viewModel::setMinTags,
            onSelectPoint = viewModel::selectClusterPoint
        )
    } else {
        // 有新版时「關於」图标原地旋转：0→180° 停在「!」的形状，再转到 360° 回到「i」，循环往复。
        // 只在发现新版本时才创建无限动画，避免无更新时常驻重组。
        val hasUpdate = LocalUpdateStatus.current.hasUpdate(uiState.appVersion)
        val infoRotation = if (hasUpdate) {
            val spin = rememberInfiniteTransition(label = "update-icon")
            val spinAngle by spin.animateFloat(
                initialValue = 0f,
                targetValue = 360f,
                animationSpec = infiniteRepeatable(
                    animation = keyframes {
                        durationMillis = 2000
                        0f at 0
                        180f at 500
                        180f at 1000
                        360f at 1500
                        360f at 2000
                    },
                    repeatMode = RepeatMode.Restart
                ),
                label = "update-icon-angle"
            )
            spinAngle
        } else {
            0f
        }
        val headerContainer = SiongTheme.colors.headerContainer
        val headerContent = SiongTheme.colors.headerContent
        val filtersActive = uiState.filters.selected != null

        Scaffold(
            topBar = {
                Column {
                    TopAppBar(
                        title = {
                            val suffix = if (uiState.dbOutdated) " - 有更新" else ""
                            Text(
                                text = "湘典 (${uiState.appVersion}$suffix)",
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = 0.3.sp
                            )
                        },
                        actions = {
                            IconButton(onClick = { showResearchDialog = true }) {
                                Icon(
                                    SiongIcons.Research,
                                    contentDescription = "研究",
                                    tint = headerContent
                                )
                            }
                            Box {
                                IconButton(onClick = { showFilterDialog = true }) {
                                    Icon(
                                        SiongIcons.Visibility,
                                        contentDescription = "方言篩選",
                                        tint = headerContent
                                    )
                                }
                                // 当前处于方言筛选态时，在筛选图标右上角叠加一个激活圆点。
                                if (filtersActive) {
                                    Box(
                                        modifier = Modifier
                                            .align(Alignment.TopEnd)
                                            .padding(top = 10.dp, end = 10.dp)
                                            .size(8.dp)
                                            .clip(CircleShape)
                                            .background(headerContent)
                                    )
                                }
                            }
                            IconButton(onClick = { showInfoDialog = true }) {
                                Icon(
                                    Icons.Default.Info,
                                    contentDescription = "關於",
                                    tint = headerContent,
                                    modifier = Modifier.rotate(infoRotation)
                                )
                            }
                        },
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = headerContainer,
                            titleContentColor = headerContent,
                            actionIconContentColor = headerContent
                        )
                    )
                    // 深色模式下顶栏与内容区之间保留一道细分隔线，亮色下也作为纸面层次的收边。
                    HorizontalDivider(
                        thickness = 1.dp,
                        color = MaterialTheme.colorScheme.outlineVariant
                    )
                }
            }
        ) { padding ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
            ) {
                SearchDock(
                    query = uiState.query,
                    mode = uiState.mode,
                    filters = uiState.filters,
                    onQueryChange = viewModel::updateQuery,
                    onSearch = viewModel::search,
                    onModeSelect = viewModel::updateMode,
                    onOpenFilter = { showFilterDialog = true },
                    onResetFilters = { viewModel.updateFilters(DialectFilters(null)) }
                )
                ResultsPane(
                    uiState = uiState,
                    listState = listState,
                    onJumpTo = { index -> scope.launch { listState.animateScrollToItem(index) } }
                )
            }
        }

        if (showFilterDialog) {
            DialectFilterDialog(
                tree = uiState.dialectTree,
                filters = uiState.filters,
                onDismiss = { showFilterDialog = false },
                onFiltersChange = viewModel::updateFilters
            )
        }

        if (showInfoDialog) {
            InfoDialog(viewModel = viewModel, onDismiss = { showInfoDialog = false })
        }

        if (showResearchDialog) {
            ResearchDialog(
                onDismiss = { showResearchDialog = false },
                onOpenClusterAnalysis = {
                    showResearchDialog = false
                    viewModel.openClusterAnalysis()
                }
            )
        }
    }
}

/** 顶部检索控制区：搜索栏 + 模式分段胶囊 + 筛选提示，底部以 1dp 细线与结果区分隔。 */
@Composable
private fun SearchDock(
    query: String,
    mode: SearchMode,
    filters: DialectFilters,
    onQueryChange: (String) -> Unit,
    onSearch: () -> Unit,
    onModeSelect: (SearchMode) -> Unit,
    onOpenFilter: () -> Unit,
    onResetFilters: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainerLow)
    ) {
        SearchBar(
            query = query,
            mode = mode,
            onQueryChange = onQueryChange,
            onSearch = onSearch
        )
        ModeSelector(selected = mode, onSelect = onModeSelect)
        if (filters.selected != null) {
            ActiveFilterHint(onOpenFilter = onOpenFilter, onResetFilters = onResetFilters)
        }
        Spacer(modifier = Modifier.height(10.dp))
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
}

@Composable
private fun SearchBar(
    query: String,
    mode: SearchMode,
    onQueryChange: (String) -> Unit,
    onSearch: () -> Unit
) {
    OutlinedTextField(
        value = query,
        onValueChange = onQueryChange,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .padding(top = 12.dp, bottom = 8.dp),
        leadingIcon = {
            Icon(
                Icons.Default.Search,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary
            )
        },
        placeholder = {
            Text(
                text = disp(
                    when (mode) {
                        SearchMode.CHAR -> "輸入漢字檢索"
                        SearchMode.COGNATE -> "輸入中英義項或構擬祖型檢索"
                        SearchMode.MEANING -> "輸入注釋內容匹配檢索"
                    }
                ),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        },
        trailingIcon = {
            if (query.isNotEmpty()) {
                IconButton(
                    onClick = { onQueryChange("") },
                    modifier = Modifier.size(48.dp)
                ) {
                    Icon(
                        Icons.Default.Clear,
                        contentDescription = disp("清除"),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        },
        singleLine = true,
        shape = RoundedCornerShape(28.dp),
        textStyle = MaterialTheme.typography.bodyLarge.copy(
            color = MaterialTheme.colorScheme.onSurface
        ),
        keyboardActions = KeyboardActions(onSearch = { onSearch() }),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = MaterialTheme.colorScheme.surface,
            unfocusedContainerColor = MaterialTheme.colorScheme.surface,
            focusedBorderColor = MaterialTheme.colorScheme.primary,
            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
            cursorColor = MaterialTheme.colorScheme.primary,
            focusedTextColor = MaterialTheme.colorScheme.onSurface,
            unfocusedTextColor = MaterialTheme.colorScheme.onSurface,
            focusedLeadingIconColor = MaterialTheme.colorScheme.primary,
            unfocusedLeadingIconColor = MaterialTheme.colorScheme.primary,
            focusedTrailingIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
            unfocusedTrailingIconColor = MaterialTheme.colorScheme.onSurfaceVariant
        )
    )
}

@Composable
private fun ModeSelector(selected: SearchMode, onSelect: (SearchMode) -> Unit) {
    val primary = MaterialTheme.colorScheme.primary
    val onPrimary = MaterialTheme.colorScheme.onPrimary
    val onSurfaceVariant = MaterialTheme.colorScheme.onSurfaceVariant
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(3.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            SearchMode.entries.forEach { mode ->
                val isSelected = selected == mode
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 40.dp)
                        .clip(RoundedCornerShape(17.dp))
                        .background(if (isSelected) primary else Color.Transparent)
                        .clickable { onSelect(mode) },
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = disp(mode.label),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                        color = if (isSelected) onPrimary else onSurfaceVariant,
                        maxLines = 1
                    )
                }
            }
        }
    }
}

/** 轻巧的「已篩選分區」提示条：整条可点开筛选弹窗，右侧可一键重设。 */
@Composable
private fun ActiveFilterHint(
    onOpenFilter: () -> Unit,
    onResetFilters: () -> Unit
) {
    val container = SiongTheme.colors.warningContainer
    val content = SiongTheme.colors.warningContent
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .padding(top = 8.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(container)
            .clickable(onClick = onOpenFilter)
            .padding(horizontal = 12.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(
            SiongIcons.Visibility,
            contentDescription = null,
            tint = content,
            modifier = Modifier.size(16.dp)
        )
        Text(
            text = disp("已篩選分區"),
            style = MaterialTheme.typography.labelMedium,
            color = content,
            modifier = Modifier.weight(1f)
        )
        Text(
            text = disp("重設篩選"),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = content,
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onResetFilters)
                .padding(horizontal = 8.dp, vertical = 8.dp)
        )
    }
}

@Composable
private fun ResultsPane(
    uiState: SearchUiState,
    listState: LazyListState,
    onJumpTo: (Int) -> Unit
) {
    when {
        uiState.loading -> CenteredBox {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                CircularProgressIndicator(
                    color = MaterialTheme.colorScheme.primary,
                    strokeWidth = 3.dp,
                    modifier = Modifier.size(32.dp)
                )
                Text(
                    text = disp("檢索中…"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        !uiState.searched && uiState.results.isEmpty() -> CenteredBox {
            WelcomeGuide(mode = uiState.mode)
        }
        uiState.searched && uiState.results.isEmpty() -> CenteredBox {
            val error = uiState.error
            if (error != null) {
                SiongEmptyState(
                    title = "查詢出錯",
                    subtitle = error,
                    isError = true
                )
            } else {
                SiongEmptyState(
                    title = "無結果",
                    subtitle = "可嘗試更換關鍵詞或放寬方言篩選"
                )
            }
        }
        else -> Row(modifier = Modifier.fillMaxSize()) {
            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                itemsIndexed(
                    uiState.results,
                    key = { index, group -> resultKey(index, group) }
                ) { _, group ->
                    ResultCard(group)
                }
            }
            if (uiState.results.size > 1) {
                Box(
                    modifier = Modifier
                        .width(1.dp)
                        .fillMaxHeight()
                        .padding(vertical = 10.dp)
                        .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f))
                )
                ResultNavRail(
                    results = uiState.results,
                    listState = listState,
                    contentPadding = PaddingValues(vertical = 6.dp),
                    onJumpTo = onJumpTo
                )
            }
        }
    }
}

/** 初始欢迎引导态：根据当前模式给出简明繁体说明与示例提示，而不是一片空白。 */
@Composable
private fun WelcomeGuide(mode: SearchMode) {
    val title: String
    val description: String
    val examples: List<String>
    when (mode) {
        SearchMode.CHAR -> {
            title = "檢索字音與方言讀音"
            description = "輸入漢字，查看各方言點的國際音標讀音、註釋與同源詞。"
            examples = listOf("湘", "行", "水")
        }
        SearchMode.MEANING -> {
            title = "檢索釋義與註釋"
            description = "輸入注釋中的關鍵詞，以子串比對找出對應字組與方言讀音。"
            examples = listOf("彎腰", "下雨")
        }
        SearchMode.COGNATE -> {
            title = "檢索同源詞組"
            description = "輸入義項標籤或構擬祖型，查找跨方言的同源詞組。"
            examples = listOf("彎腰", "Press")
        }
    }
    Column(
        modifier = Modifier.padding(horizontal = 32.dp, vertical = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Box(
            modifier = Modifier
                .size(72.dp)
                .clip(CircleShape)
                .background(MaterialTheme.colorScheme.primaryContainer),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                SiongIcons.Research,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(32.dp)
            )
        }
        Text(
            text = disp(title),
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center
        )
        Text(
            text = disp(description),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            lineHeight = 21.sp
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            examples.forEach { example ->
                SiongPillBadge(text = example)
            }
        }
        Text(
            text = disp("輸入完成後按鍵盤上的搜尋鍵開始檢索"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
    }
}

/** 结果列表右侧的竖向快速跳转条（只显示前两个字），高亮当前正在浏览的条目。 */
@Composable
private fun ResultNavRail(
    results: List<CharGroup>,
    listState: LazyListState,
    contentPadding: PaddingValues,
    onJumpTo: (Int) -> Unit
) {
    val currentIndex = listState.firstVisibleItemIndex
    LazyColumn(
        modifier = Modifier
            .width(42.dp)
            .fillMaxHeight(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(2.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        itemsIndexed(
            results,
            key = { index, group -> resultKey(index, group) }
        ) { index, group ->
            val active = index == currentIndex
            Box(
                modifier = Modifier
                    .width(34.dp)
                    .heightIn(min = 36.dp)
                    .clip(RoundedCornerShape(50))
                    .background(
                        if (active) MaterialTheme.colorScheme.primaryContainer
                        else Color.Transparent
                    )
                    .clickable { onJumpTo(index) }
                    .padding(horizontal = 2.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = displayTitle(group.chars).take(2),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                    color = if (active) MaterialTheme.colorScheme.primary
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1
                )
            }
        }
    }
}

@Composable
private fun CenteredBox(content: @Composable () -> Unit) {
    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center
    ) { content() }
}

/**
 * LazyColumn 的稳定 key：同一张卡在列表中唯一。
 * 逐字检索时同一个字可能出现两次（如「哈哈」），只用 chars＋subtitle 会撞 key 而崩溃，
 * 因此把列表下标也带上。
 */
private fun resultKey(index: Int, group: CharGroup) =
    "${index}:${group.chars}_${group.subtitle}"

/**
 * 方言筛选对话框：摊平整棵分区树，全部展开、不可折叠。
 *
 * 每行列出一个节点（缩进体现层级），整行点击切换该节点下的全部叶子；
 * 父节点显示子树三态。标题栏下方提供即时过滤输入框，可按节点名快速定位。
 * 变更即时套用到检索（[DialectFilters]），不需要关对话框。
 */
@Composable
private fun DialectFilterDialog(
    tree: List<DialectNode>,
    filters: DialectFilters,
    onDismiss: () -> Unit,
    onFiltersChange: (DialectFilters) -> Unit
) {
    val rows = remember(tree) { flattenDialectTree(tree) }
    val allLeaves = remember(tree) { allLeafPaths(tree) }
    var filterQuery by remember { mutableStateOf("") }
    val filteredRows = remember(tree, filterQuery) {
        if (filterQuery.isBlank()) rows else filterDialectRows(tree, filterQuery.trim())
    }

    SiongDialogShell(
        title = "方言篩選",
        onDismiss = onDismiss,
        modifier = Modifier.testTag("filter_dialog"),
        actions = {
            // 三個操作按钮像「關於」一样放在标题行右侧：全選 / 全不選 / 關閉。
            TextButton(
                onClick = { onFiltersChange(DialectFilters(null)) },
                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp),
                modifier = Modifier.testTag("filter_select_all")
            ) { Text(disp("全選"), style = MaterialTheme.typography.labelMedium) }
            TextButton(
                onClick = { onFiltersChange(DialectFilters(emptySet())) },
                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp),
                modifier = Modifier.testTag("filter_select_none")
            ) { Text(disp("全不選"), style = MaterialTheme.typography.labelMedium) }
            TextButton(
                onClick = onDismiss,
                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp),
                modifier = Modifier.testTag("filter_close")
            ) { Text(disp("關閉"), style = MaterialTheme.typography.labelMedium) }
        }
    ) {
        OutlinedTextField(
            value = filterQuery,
            onValueChange = { filterQuery = it },
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            placeholder = {
                Text(
                    text = disp("快速篩選分區名稱"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            },
            leadingIcon = {
                Icon(
                    Icons.Default.Search,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(18.dp)
                )
            },
            trailingIcon = {
                if (filterQuery.isNotEmpty()) {
                    IconButton(
                        onClick = { filterQuery = "" },
                        modifier = Modifier.size(44.dp)
                    ) {
                        Icon(
                            Icons.Default.Clear,
                            contentDescription = disp("清除"),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            },
            singleLine = true,
            shape = RoundedCornerShape(24.dp),
            textStyle = MaterialTheme.typography.bodyMedium.copy(
                color = MaterialTheme.colorScheme.onSurface
            ),
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surface,
                unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                focusedBorderColor = MaterialTheme.colorScheme.primary,
                unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                cursorColor = MaterialTheme.colorScheme.primary
            )
        )
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        when {
            rows.isEmpty() -> Text(
                text = disp("暫無分區資料"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(20.dp)
            )
            filteredRows.isEmpty() -> Text(
                text = disp("找不到匹配的分區"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(20.dp)
            )
            else -> LazyColumn(
                modifier = Modifier.heightIn(max = 420.dp),
                contentPadding = PaddingValues(vertical = 4.dp)
            ) {
                itemsIndexed(filteredRows, key = { _, row -> row.first.path }) { _, row ->
                    val (node, depth) = row
                    DialectFilterRow(
                        node = node,
                        depth = depth,
                        state = triStateOf(nodeLeafPaths(node), filters.selected),
                        onToggle = {
                            onFiltersChange(
                                DialectFilters(
                                    toggleLeaves(filters.selected, nodeLeafPaths(node), allLeaves)
                                )
                            )
                        }
                    )
                }
            }
        }
    }
}

/** 按节点名过滤树：命中的节点连同整棵子树保留；仅子节点命中时保留祖先作为层级上下文。 */
private fun filterDialectRows(tree: List<DialectNode>, query: String): List<Pair<DialectNode, Int>> {
    fun visit(nodes: List<DialectNode>, depth: Int): List<Pair<DialectNode, Int>> =
        nodes.flatMap { node ->
            if (node.name.contains(query, ignoreCase = true)) {
                listOf(node to depth) + flattenDialectTree(node.children, depth + 1)
            } else {
                val childRows = visit(node.children, depth + 1)
                if (childRows.isEmpty()) emptyList() else listOf(node to depth) + childRows
            }
        }
    return visit(tree, 0)
}

/** 一组叶子的三态：未筛选（selected == null）视为全选。 */
private fun triStateOf(leaves: Set<String>, selected: Set<String>?): ToggleableState = when {
    selected == null -> ToggleableState.On
    leaves.all { it in selected } -> ToggleableState.On
    leaves.none { it in selected } -> ToggleableState.Off
    else -> ToggleableState.Indeterminate
}

/** 一行方言节点：整行点击切换该节点下的全部叶子；父节点按子树显示三态。 */
@Composable
private fun DialectFilterRow(
    node: DialectNode,
    depth: Int,
    state: ToggleableState,
    onToggle: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .background(
                if (depth == 0) MaterialTheme.colorScheme.surfaceContainerLow
                else Color.Transparent
            )
            .clickable(onClick = onToggle)
            .padding(start = (8 + depth * 16).dp, top = 2.dp, bottom = 2.dp, end = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        // 勾选状态由整行的 onClick 负责，避免勾选框与行各触发一次
        TriStateCheckbox(state = state, onClick = null)
        Text(
            text = disp(node.name),
            style = if (depth == 0) MaterialTheme.typography.titleSmall
            else MaterialTheme.typography.bodyMedium,
            fontWeight = if (depth == 0) FontWeight.Bold else FontWeight.Normal,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f)
        )
        SiongPillBadge(text = disp("${node.pointCount} 點"))
    }
}
