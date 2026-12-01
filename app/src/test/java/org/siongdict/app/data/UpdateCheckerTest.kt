package org.siongdict.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Release `tag_name` 解析、GitHub 优先／Gitee 备用的退让逻辑与来源网址（纯函数，不联网）。
 * 只取 `/releases/latest` 的 tag；字段缺失或畸形一律 null，由调用方按「失败静默」处理。
 */
class UpdateCheckerTest {

    @Test
    fun parsesTagName() {
        assertEquals(
            "应解析出 tag_name",
            "0.5-alpha.3",
            UpdateChecker.parseLatestTag("{\"tag_name\": \"0.5-alpha.3\"}")
        )
        assertEquals(
            "应忽略其它字段与空白",
            "0.5-alpha.4",
            UpdateChecker.parseLatestTag(
                "{\"url\": \"https://api.github.com/repos/x/y/releases/1\", " +
                    "\"tag_name\":\"0.5-alpha.4\", \"name\": \"0.5-alpha.4\"}"
            )
        )
    }

    @Test
    fun missingOrMalformedReturnsNull() {
        assertNull("缺少 tag_name 应为 null", UpdateChecker.parseLatestTag("{}"))
        assertNull("空字符串应为 null", UpdateChecker.parseLatestTag(""))
        assertNull("非 JSON 文本应为 null", UpdateChecker.parseLatestTag("not json"))
        assertNull(
            "tag_name 为空值应为 null",
            UpdateChecker.parseLatestTag("{\"tag_name\": \"\"}")
        )
    }

    @Test
    fun checkWithFallbackPrefersGitHubAndSkipsGitee() {
        val calls = mutableListOf<UpdateSource>()
        val result = UpdateChecker.checkWithFallback("0.5-alpha.5") { source ->
            calls += source
            if (source == UpdateSource.GITHUB) {
                UpdateResult("0.5-alpha.9", true, null)
            } else {
                UpdateResult("0.5-alpha.7", true, null)
            }
        }
        assertEquals("GitHub 成功时不应再查 Gitee", listOf(UpdateSource.GITHUB), calls)
        assertEquals("应返回 GitHub 的 tag", "0.5-alpha.9", result.latestTag)
        assertEquals("来源应为 GitHub", UpdateSource.GITHUB, result.source)
        assertTrue("应判定有新版本", result.newer)
        assertNull("不应带错误", result.error)
    }

    @Test
    fun checkWithFallbackFallsBackToGitee() {
        val calls = mutableListOf<UpdateSource>()
        val result = UpdateChecker.checkWithFallback("0.5-alpha.5") { source ->
            calls += source
            when (source) {
                UpdateSource.GITHUB -> UpdateResult(null, false, "HTTP 503")
                UpdateSource.GITEE -> UpdateResult("0.5-alpha.9", true, null)
            }
        }
        assertEquals("应先 GitHub、后 Gitee", listOf(UpdateSource.GITHUB, UpdateSource.GITEE), calls)
        assertEquals("应返回 Gitee 的 tag", "0.5-alpha.9", result.latestTag)
        assertEquals("来源应为 Gitee", UpdateSource.GITEE, result.source)
        assertTrue("应判定有新版本", result.newer)
        assertNull("成功时不应带错误", result.error)
    }

    @Test
    fun checkWithFallbackCombinesBothErrors() {
        val result = UpdateChecker.checkWithFallback("0.5-alpha.5") { source ->
            when (source) {
                UpdateSource.GITHUB -> UpdateResult(null, false, "HTTP 500")
                UpdateSource.GITEE -> UpdateResult(null, false, "timeout")
            }
        }
        assertNull("两边都失败时没有 tag", result.latestTag)
        assertEquals("两边错误应以「；」串接", "GitHub: HTTP 500；Gitee: timeout", result.error)
        assertEquals("两边都失败时来源记 GitHub", UpdateSource.GITHUB, result.source)
    }

    @Test
    fun checkWithFallbackUsesNetworkErrorWhenBothMessagesBlank() {
        val result = UpdateChecker.checkWithFallback("0.5-alpha.5") { _ ->
            UpdateResult(null, false, null)
        }
        assertEquals("两边都没消息时退回「網路錯誤」", "網路錯誤", result.error)
    }

    @Test
    fun releaseUrlMatchesSource() {
        assertEquals(
            "默认应指向 GitHub Release 页",
            "https://github.com/xiang9916/SiongDict/releases/tag/0.5-alpha.9",
            UpdateChecker.releaseUrl("0.5-alpha.9")
        )
        assertEquals(
            "显式 GitHub 同上",
            "https://github.com/xiang9916/SiongDict/releases/tag/0.5-alpha.9",
            UpdateChecker.releaseUrl("0.5-alpha.9", UpdateSource.GITHUB)
        )
        assertEquals(
            "Gitee 应指向 Gitee Release 页",
            "https://gitee.com/xiang9916/SiongDict/releases/tag/0.5-alpha.9",
            UpdateChecker.releaseUrl("0.5-alpha.9", UpdateSource.GITEE)
        )
    }

    @Test
    fun updateSourceFromKey() {
        assertEquals(UpdateSource.GITHUB, UpdateSource.fromKey("github"))
        assertEquals(UpdateSource.GITEE, UpdateSource.fromKey("gitee"))
        assertEquals("null 应退回 GitHub", UpdateSource.GITHUB, UpdateSource.fromKey(null))
        assertEquals("未知字符串应退回 GitHub", UpdateSource.GITHUB, UpdateSource.fromKey("unknown"))
        assertEquals("大小写不符也应退回 GitHub", UpdateSource.GITHUB, UpdateSource.fromKey("GITHUB"))
    }
}
