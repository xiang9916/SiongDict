package org.siongdict.app.data

import android.util.Log
import java.net.HttpURLConnection
import java.net.URL

/**
 * 更新检查的来源：GitHub 为主、Gitee 为备用。
 *
 * [key] 是写进偏好档的字面值，改了就与新版本之前的缓存对不上（[fromKey] 会退回 [GITHUB]）。
 */
enum class UpdateSource(val key: String) {
    GITHUB("github"),
    GITEE("gitee");

    companion object {
        /** 未知或缺失的键一律视为 [GITHUB]，缓存里残留的旧值不会让检查失效。 */
        fun fromKey(key: String?): UpdateSource = entries.firstOrNull { it.key == key } ?: GITHUB
    }
}

/**
 * 一次更新检查的结果。
 *
 * [source] 记下这个结果是从哪个站点查到的（默认 [UpdateSource.GITHUB]）；
 * 界面据此把「點按查看」开到 GitHub 或 Gitee 的 Release 页。
 */
data class UpdateResult(
    val latestTag: String?,
    val newer: Boolean,
    val error: String?,
    val source: UpdateSource = UpdateSource.GITHUB,
)

/**
 * 启动时与手动「檢查更新」共用的 Release 查询：先查 GitHub，失败再查 Gitee。
 *
 * 只取最新一版（两家都是 releases/latest，已排除 draft 与 prerelease），
 * 不下载任何内容、不上传任何资料、不带任何 API key 或 token（走匿名公开 GET）；
 * 失败一律静默（[UpdateResult.error] 只在「關於」面板里显示）。
 */
internal object UpdateChecker {

    private const val TAG = "UpdateChecker"

    const val GITHUB_LATEST_RELEASE_URL =
        "https://api.github.com/repos/xiang9916/SiongDict/releases/latest"
    const val GITEE_LATEST_RELEASE_URL =
        "https://gitee.com/api/v5/repos/xiang9916/SiongDict/releases/latest"
    const val GITHUB_RELEASE_PAGE_PREFIX = "https://github.com/xiang9916/SiongDict/releases/tag/"
    const val GITEE_RELEASE_PAGE_PREFIX = "https://gitee.com/xiang9916/SiongDict/releases/tag/"

    /** 连不上就别等太久：连接 5 秒、读取 8 秒。 */
    const val CONNECT_TIMEOUT_MS = 5_000
    const val READ_TIMEOUT_MS = 8_000

    /** 对应 [tag] 的 Release 页地址；站点由 [source] 决定，默认 GitHub。 */
    fun releaseUrl(tag: String, source: UpdateSource = UpdateSource.GITHUB): String =
        when (source) {
            UpdateSource.GITHUB -> GITHUB_RELEASE_PAGE_PREFIX + tag
            UpdateSource.GITEE -> GITEE_RELEASE_PAGE_PREFIX + tag
        }

    /** 阻塞查询：先 GitHub、后 Gitee；调用方负责放到 IO 线程。 */
    fun check(currentVersion: String): UpdateResult =
        checkWithFallback(currentVersion) { source -> checkSource(currentVersion, source) }

    /**
     * GitHub 优先、Gitee 备用的纯逻辑部分（[fetchFrom] 可注入，便于 JVM 单测）。
     *
     * GitHub 拿到 tag 且无错误就直接返回，不会触碰 Gitee；否则再试 Gitee。
     * 两边都失败时把两边的错误用「；」串起来（缺哪边就只写另一边），仍然为空则写「網路錯誤」。
     */
    internal fun checkWithFallback(
        currentVersion: String,
        fetchFrom: (UpdateSource) -> UpdateResult,
    ): UpdateResult {
        val github = fetchFrom(UpdateSource.GITHUB)
        if (github.latestTag != null && github.error == null) {
            return github.copy(source = UpdateSource.GITHUB)
        }
        val gitee = fetchFrom(UpdateSource.GITEE)
        if (gitee.latestTag != null && gitee.error == null) {
            return gitee.copy(source = UpdateSource.GITEE)
        }
        val combinedError = listOfNotNull(
            github.error?.let { "GitHub: " + it },
            gitee.error?.let { "Gitee: " + it },
        ).joinToString("；").ifBlank { "網路錯誤" }
        return UpdateResult(null, false, combinedError, UpdateSource.GITHUB)
    }

    /** 向单一站点发一次匿名公开 GET；非 2xx、解析失败与异常都收敛成带 [source] 的结果。 */
    fun checkSource(currentVersion: String, source: UpdateSource): UpdateResult {
        val url = when (source) {
            UpdateSource.GITHUB -> GITHUB_LATEST_RELEASE_URL
            UpdateSource.GITEE -> GITEE_LATEST_RELEASE_URL
        }
        val accept = when (source) {
            UpdateSource.GITHUB -> "application/vnd.github+json"
            UpdateSource.GITEE -> "application/json"
        }
        return try {
            val connection = URL(url).openConnection() as HttpURLConnection
            connection.requestMethod = "GET"
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            connection.setRequestProperty("Accept", accept)
            connection.setRequestProperty("User-Agent", "SiongDict/" + currentVersion.ifBlank { "unknown" })
            try {
                val code = connection.responseCode
                if (code !in 200..299) {
                    return UpdateResult(null, false, "HTTP " + code, source)
                }
                val body = connection.inputStream.bufferedReader().use { it.readText() }
                val tag = parseLatestTag(body)
                    ?: return UpdateResult(null, false, "無法解析版本資訊", source)
                val newer = currentVersion.isNotBlank() && compareVersions(currentVersion, tag) < 0
                UpdateResult(tag, newer, null, source)
            } finally {
                connection.disconnect()
            }
        } catch (e: Exception) {
            Log.w(TAG, "檢查更新失敗（" + source.key + "）", e)
            UpdateResult(null, false, e.message ?: "網路錯誤", source)
        }
    }

    /** 从 GitHub 的 JSON 里取 `"tag_name": "0.5-alpha.3"`；纯函数，便于 JVM 单测。 */
    fun parseLatestTag(json: String): String? =
        Regex("\"tag_name\"\\s*:\\s*\"([^\"]+)\"").find(json)?.groupValues?.get(1)

    /**
     * 比较两个版本字符串：先比数字段（按 . 切分、逐段数值比较），
     * 再比预发布后缀（`0.4-rc.14` < `0.5-alpha.1`；同一数字段下带后缀 < 不带后缀）。
     *
     * @return 负数表示 a 更旧、0 相等、正数表示 a 更新。
     */
    fun compareVersions(a: String, b: String): Int {
        val (aNumbers, aPre) = splitVersion(a)
        val (bNumbers, bPre) = splitVersion(b)
        val numberResult = compareNumbers(aNumbers, bNumbers)
        if (numberResult != 0) return numberResult
        if (aPre == null && bPre == null) return 0
        if (aPre == null) return 1
        if (bPre == null) return -1
        return comparePrerelease(aPre, bPre)
    }

    private fun splitVersion(version: String): Pair<List<Int>, String?> {
        val trimmed = version.trim()
        val dash = trimmed.indexOf('-')
        val numbersPart = if (dash >= 0) trimmed.substring(0, dash) else trimmed
        val pre = if (dash >= 0) trimmed.substring(dash + 1) else null
        val numbers = numbersPart.split('.').map { it.toIntOrNull() ?: 0 }
        return numbers to pre
    }

    private fun compareNumbers(a: List<Int>, b: List<Int>): Int {
        val size = maxOf(a.size, b.size)
        for (i in 0 until size) {
            val left = a.getOrElse(i) { 0 }
            val right = b.getOrElse(i) { 0 }
            if (left != right) return left.compareTo(right)
        }
        return 0
    }

    /** 逐段比较预发布后缀：数字段按数值比，字母段按字典序；数字段比字母段「更新」。 */
    private fun comparePrerelease(a: String, b: String): Int {
        val aParts = a.split('.', '-')
        val bParts = b.split('.', '-')
        val size = maxOf(aParts.size, bParts.size)
        for (i in 0 until size) {
            val left = aParts.getOrNull(i) ?: return -1
            val right = bParts.getOrNull(i) ?: return 1
            val leftNumber = left.toIntOrNull()
            val rightNumber = right.toIntOrNull()
            val result = when {
                leftNumber != null && rightNumber != null -> leftNumber.compareTo(rightNumber)
                leftNumber != null -> 1
                rightNumber != null -> -1
                else -> left.compareTo(right)
            }
            if (result != 0) return result
        }
        return 0
    }
}
