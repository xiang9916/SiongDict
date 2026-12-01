package org.siongdict.app.data

/**
 * 应用偏好档与键名的唯一定义处。
 * 版本记录（[DatabaseFiles]）、简体渲染与护眼开关（[DisplayPreferences]）、
 * 更新检查缓存（[UpdateStatus]）共用同一个档，但分属不同的键，互不干扰。
 */
internal object AppPrefs {
    const val FILE = "siongdict_prefs"
    const val KEY_APP_VERSION = "app_version"
    const val KEY_RENDER_SIMPLIFIED = "render_simplified"

    /** 最近一次查到的最新版本 tag（见 UpdateStatus）；GitHub 与 Gitee 共用同一个键。 */
    const val KEY_UPDATE_LATEST = "update_latest"

    /** 最近一次查到该 tag 的来源（github／gitee，见 UpdateSource）；用于把 Release 页开到对应站点。 */
    const val KEY_UPDATE_SOURCE = "update_source"

    /** 护眼模式开关（见 DisplayPreferences）。 */
    const val KEY_EYE_CARE = "eye_care"
}
