package org.siongdict.app.ui

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.siongdict.app.data.CognateMembership
import org.siongdict.app.data.DialectProfile
import org.siongdict.app.data.SearchMode
import org.siongdict.app.fakes.FakeCognateBook
import org.siongdict.app.fakes.FakeLexicon
import org.siongdict.app.fakes.FakeMaintenance
import org.siongdict.app.fakes.cognateEntry
import org.siongdict.app.fakes.cognateGroup
import org.siongdict.app.fakes.result

@OptIn(ExperimentalCoroutinesApi::class)
class SearchViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val maintenance = FakeMaintenance()
    private val lexicon = FakeLexicon()
    private val cognates = FakeCognateBook()

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel() = SearchViewModel(maintenance, lexicon, cognates, "test", dispatcher)

    /**
     * 聚类测试资料：甲乙共享 Press/Hide 两个义项且同音类组，丙丁共享 Cut/Bend，
     * 戊无同源词（不算 active），己只有 1 个义项（用于验证 minTags 门槛）。
     */
    private fun seedClusterData() {
        lexicon.onDialectProfiles = {
            listOf(
                DialectProfile("甲", "湘語－甲區", "#1E88E5", "01"),
                DialectProfile("乙", "湘語－甲區", "#E53935", "02"),
                DialectProfile("丙", "湘語－乙區", "#43A047", "03"),
                DialectProfile("丁", "湘語－乙區", "#FDD835", "04"),
                DialectProfile("戊", "湘語－丙區", "#8E24AA", "05"),
                DialectProfile("己", "湘語－丙區", "#FB8C00", "06")
            )
        }
        cognates.onMemberships = {
            listOf(
                CognateMembership("甲", "Press_gin4", "Press"),
                CognateMembership("甲", "Hide_dzɔŋ2", "Hide"),
                CognateMembership("乙", "Press_gin4", "Press"),
                CognateMembership("乙", "Hide_dzɔŋ2", "Hide"),
                CognateMembership("丙", "Cut_sa1", "Cut"),
                CognateMembership("丙", "Bend_van1", "Bend"),
                CognateMembership("丁", "Cut_sa1", "Cut"),
                CognateMembership("丁", "Bend_van1", "Bend"),
                CognateMembership("己", "Sit_tu6", "Sit")
            )
        }
    }

    @Test
    fun charSearchBuildsOneCardPerVariantSortedByDialectCount() = runTest(dispatcher) {
        lexicon.onVariantsOf = { ch -> if (ch == "湘") listOf("湘", "湘2") else listOf(ch) }
        lexicon.onSearchByChar = { hz ->
            when (hz) {
                "湘" -> listOf(result("湘", "甲", "a1"), result("湘", "乙", "b1"))
                "湘2" -> listOf(result("湘2", "甲", "c1"))
                else -> emptyList()
            }
        }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("湘")
        vm.search()
        advanceUntilIdle()

        val results = vm.uiState.value.results
        assertEquals(2, results.size)
        assertEquals("湘", results[0].chars)
        assertEquals(2, results[0].entries.size)
        assertEquals("湘2", results[1].chars)
    }

    @Test
    fun meaningSearchGroupsByCharGroup() = runTest(dispatcher) {
        lexicon.onSearchByMeaning = {
            listOf(result("字A", "甲", "1"), result("字A", "乙", "2"), result("字B", "甲", "3"))
        }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("彎腰")
        vm.updateMode(SearchMode.MEANING)
        vm.search()
        advanceUntilIdle()

        val results = vm.uiState.value.results
        assertEquals(listOf("字A", "字B"), results.map { it.chars })
        assertEquals(2, results[0].entries.size)
    }

    @Test
    fun meaningSearchPassesRawKeywordAndGroupsByCharGroup() = runTest(dispatcher) {
        // 子串與「~」本字展開都在資料層（LocalLexicon）做；ViewModel 只負責原樣傳遞與分組。
        lexicon.onSearchByMeaning = { keyword ->
            listOf(result("尋", "甲", "dʑin2", note = keyword), result("尋", "乙", "dʑin2", note = keyword))
        }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("尋東西")
        vm.updateMode(SearchMode.MEANING)
        vm.search()
        advanceUntilIdle()

        assertEquals(listOf("尋東西"), lexicon.meaningQueries)
        val card = vm.uiState.value.results.single()
        assertEquals("尋", card.chars)
        assertEquals(2, card.entries.size)
    }

    @Test
    fun charSearchPassesCharsSoHomophonesDoNotCrossLink() = runTest(dispatcher) {
        // 岳陽路口 tsa7 同音「炙」（动词,~火:烤火）与「啄」（鸡哩~米）；只有「啄」在 Peck_tʃuat7。
        // ViewModel 必须把 chars 传给数据层，数据层才能严格区分同音异字。
        lexicon.onSearchByChar = { hz ->
            if (hz == "炙") listOf(result("炙", "岳陽路口", "tsa7", note = "动词,~火:烤火")) else emptyList()
        }
        cognates.onGroupFor = { _, _, chars ->
            // 模拟严格匹配的数据层：只有「啄」查得到组。
            if (chars == "啄") cognateGroup("Peck_tʃuat7", "啄", cognateEntry("岳陽路口", "tsa7"))
            else null
        }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("炙")
        vm.search()
        advanceUntilIdle()

        val card = vm.uiState.value.results.single()
        assertEquals("炙", card.chars)
        assertEquals(listOf(Triple("岳陽路口", "tsa7", "炙")), cognates.groupForCalls)
        assertNull("同音异字不得连到 Peck_tʃuat7", card.entries.single().cognate)

        // 正对照：「啄」那张卡仍应挂上组。
        lexicon.onSearchByChar = { hz ->
            if (hz == "啄") listOf(result("啄", "岳陽路口", "tsa7", note = "鸡哩~米")) else emptyList()
        }
        vm.updateQuery("啄")
        vm.search()
        advanceUntilIdle()
        assertEquals(
            "Peck_tʃuat7",
            vm.uiState.value.results.single().entries.single().cognate?.groupId
        )
    }

    @Test
    fun cognateLookupUsesLaterPronOfSameDialectWhenFirstHasNoGroup() = runTest(dispatcher) {
        // 同一方言点同一字组可有多个读音；第一个读音查不到组时应继续试后面的读音（仍严格带 chars）。
        lexicon.onSearchByChar = {
            listOf(result("啄", "岳陽路口", "tsa7"), result("啄", "岳陽路口", "tsa8"))
        }
        cognates.onGroupFor = { _, ipa, chars ->
            if (chars == "啄" && ipa == "tsa8") {
                cognateGroup("Peck_tʃuat7", "啄", cognateEntry("岳陽路口", "tsa8"))
            } else {
                null
            }
        }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("啄")
        vm.search()
        advanceUntilIdle()

        val entry = vm.uiState.value.results.single().entries.single()
        assertEquals("Peck_tʃuat7", entry.cognate?.groupId)
        assertEquals(
            listOf(Triple("岳陽路口", "tsa7", "啄"), Triple("岳陽路口", "tsa8", "啄")),
            cognates.groupForCalls
        )
    }

    @Test
    fun cognateSearchUsesLabelAsTitleAndGroupIdAsSubtitle() = runTest(dispatcher) {
        cognates.onSearch = {
            listOf(
                cognateGroup(
                    "Press_gin4",
                    "按",
                    cognateEntry("乙", "gin6", sortKey = "02"),
                    cognateEntry("甲", "gin6", sortKey = "01")
                )
            )
        }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("按")
        vm.updateMode(SearchMode.COGNATE)
        vm.search()
        advanceUntilIdle()

        val card = vm.uiState.value.results.single()
        assertEquals("按", card.chars)
        assertEquals("Press_gin4", card.subtitle)
        assertTrue(card.charsIsLabel)
        assertEquals(listOf("甲", "乙"), card.entries.map { it.lang })
    }

    @Test
    fun dialectFiltersHideMatchingDivision() = runTest(dispatcher) {
        lexicon.onSearchByChar = { hz -> listOf(result(hz, "甲", "a1"), result(hz, "乙", "b1")) }
        lexicon.onDialectDivision = { lang ->
            when (lang) {
                "甲" -> "湘贛－岳州"
                "乙" -> "湘南"
                else -> ""
            }
        }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("湘")
        vm.updateFilters(DialectFilters(selected = setOf("湘南")))
        vm.search()
        advanceUntilIdle()

        assertEquals(listOf("乙"), vm.uiState.value.results.flatMap { it.entries }.map { it.lang })
    }

    @Test
    fun filterChangeRerunsSearchAndLoadsDialectTree() = runTest(dispatcher) {
        lexicon.onSearchByChar = { hz -> listOf(result(hz, "甲", "a1"), result(hz, "乙", "b1")) }
        lexicon.onDialectDivision = { lang -> if (lang == "甲") "湘贛－岳州" else "湘南" }
        lexicon.onDialectDivisions = { linkedMapOf("甲" to "湘贛－岳州", "乙" to "湘南") }
        val vm = viewModel()
        advanceUntilIdle()

        // 数据层就绪后异步载入分区树
        val tree = vm.uiState.value.dialectTree
        assertEquals(listOf("湘贛", "湘南"), tree.map { it.name })
        assertEquals(1, tree.first().children.single().pointCount)
        assertEquals(1, tree[1].pointCount)
        assertEquals(1, lexicon.divisionLoads)

        vm.updateQuery("湘")
        vm.search()
        advanceUntilIdle()
        assertEquals(2, vm.uiState.value.results.single().entries.size)
        val callsBefore = lexicon.charQueries.count { it == "湘" }

        vm.updateFilters(DialectFilters(selected = setOf("湘南")))
        advanceUntilIdle()

        assertEquals(
            "改筛选后应只保留湘南",
            listOf("乙"),
            vm.uiState.value.results.flatMap { it.entries }.map { it.lang }
        )
        assertTrue(
            "改筛选后应自动重跑检索",
            lexicon.charQueries.count { it == "湘" } > callsBefore
        )
    }

    @Test
    fun rapidSearchesKeepOnlyLatestResults() = runTest(dispatcher) {
        lexicon.onSearchByChar = { hz ->
            if (hz == "湘") delay(100)
            listOf(result(hz, "甲", "1"))
        }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("湘")
        vm.search()
        vm.updateQuery("行")
        vm.search()
        advanceUntilIdle()

        val state = vm.uiState.value
        assertTrue("最后一次检索结果应含「行」", state.results.any { it.chars == "行" })
        assertFalse("旧检索结果不得回写", state.results.any { it.chars == "湘" })
    }

    @Test
    fun resetDuringSearchClearsAndDiscardsStaleResults() = runTest(dispatcher) {
        lexicon.onSearchByChar = { delay(100); listOf(result(it, "甲", "1")) }
        maintenance.resetDelayMs = 50
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("湘")
        vm.search()
        vm.resetDatabases()
        advanceUntilIdle()

        val state = vm.uiState.value
        assertFalse(state.loading)
        assertFalse(state.searched)
        assertTrue(state.results.isEmpty())
        assertEquals(1, maintenance.resetCount)

        lexicon.onSearchByChar = { listOf(result(it, "甲", "1")) }
        vm.updateQuery("湘")
        vm.search()
        advanceUntilIdle()
        assertTrue("重置后应能继续检索", vm.uiState.value.results.isNotEmpty())
    }

    @Test
    fun searchFailureSurfacesErrorState() = runTest(dispatcher) {
        lexicon.onSearchByChar = { throw IllegalStateException("查询失败") }
        val vm = viewModel()
        advanceUntilIdle()

        vm.updateQuery("湘")
        vm.search()
        advanceUntilIdle()

        val state = vm.uiState.value
        assertFalse(state.loading)
        assertTrue(state.results.isEmpty())
        assertEquals("查询失败", state.error)
    }

    @Test
    fun outdatedDatabaseResetsOnInit() = runTest(dispatcher) {
        maintenance.outdated = true
        maintenance.resetDelayMs = 10
        val vm = viewModel()
        advanceUntilIdle()

        assertEquals(1, maintenance.resetCount)
        assertEquals(0, maintenance.prepareCount)
        assertFalse(vm.uiState.value.dbOutdated)
    }

    @Test
    fun upToDateDatabasePreparesOnInit() = runTest(dispatcher) {
        val vm = viewModel()
        advanceUntilIdle()

        assertEquals(1, maintenance.prepareCount)
        assertEquals(0, maintenance.resetCount)
        assertEquals("test", vm.uiState.value.appVersion)
    }

    // ─── 聚类分析：状态机已搬到 ClusterSession，这里只留一条委托冒烟 ───

    @Test
    fun clusterAnalysisDelegatesToSession() = runTest(dispatcher) {
        seedClusterData()
        val vm = viewModel()
        advanceUntilIdle()

        vm.openClusterAnalysis()
        advanceUntilIdle()

        val state = vm.clusterState.value
        assertTrue(state.visible)
        assertEquals(4, state.result?.points?.size ?: -1)
        assertEquals(2, state.minTags)

        // 重置资料库会作废快照并关闭页面
        vm.resetDatabases()
        advanceUntilIdle()
        assertFalse(vm.clusterState.value.visible)
        assertNull(vm.clusterState.value.result)
    }
}
