package org.siongdict.app.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.siongdict.app.ui.LocalDisplayPreferences

/** 品牌红：主题主色与顶栏共用，避免十六进制字面量散落各处。 */
val SiongDarkRed = Color(0xFF8C1D18)
val SiongCrimson = Color(0xFFE26660)

/** 护眼模式的淡黄底色；关闭时界面用宣纸微暖白。 */
val EyeCareBackground = Color(0xFFF2EEE6)

/**
 * 「当代典籍 · 墨韵朱砂」扩展语义色：Material 3 色彩槽位之外的 App 专用 Token。
 *
 * 顶栏、卡片描边、音标专用墨色、徽章、三维／地图画布与弱提示都在这里统一取值，
 * 亮色／护眼／深色三套主题各自提供完整实例，避免界面里出现写死的颜色。
 */
data class SiongExtendedColors(
    val headerContainer: Color,
    val headerContent: Color,
    val ipaText: Color,
    val cardBorder: Color,
    val badgeContainer: Color,
    val badgeContent: Color,
    val canvasBackground: Color,
    val canvasGrid: Color,
    val selectionHalo: Color,
    val selectionRing: Color,
    val warningContainer: Color,
    val warningContent: Color,
)

/** 宣纸白（浅色）语义色板：柔和微暖底 + 纯白卡片 + 朱砂墨红主色。 */
private val LightColorScheme: ColorScheme = lightColorScheme(
    primary = Color(0xFF8C1D18),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFFCEAE8),
    onPrimaryContainer = Color(0xFF5C100C),
    secondary = Color(0xFF6F5F4E),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFEFE3D3),
    onSecondaryContainer = Color(0xFF2C2118),
    tertiary = Color(0xFF7A5C3A),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFF3E3C9),
    onTertiaryContainer = Color(0xFF2B1D05),
    background = Color(0xFFFAF8F5),
    onBackground = Color(0xFF1C1917),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF1C1917),
    surfaceVariant = Color(0xFFEFEAE1),
    onSurfaceVariant = Color(0xFF5C5752),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF5F2EC),
    surfaceContainer = Color(0xFFEFECE5),
    surfaceContainerHigh = Color(0xFFE8E4DB),
    surfaceContainerHighest = Color(0xFFE2DDD3),
    outline = Color(0xFFD5CFC5),
    outlineVariant = Color(0xFFE8E3DA),
    error = Color(0xFFB3261E),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFF9DEDC),
    onErrorContainer = Color(0xFF410E0B),
)

/** 古籍护眼纸：比底色浅一档的纸面卡片，使卡片在护眼模式下清晰浮现。 */
private val EyeCareColorScheme: ColorScheme = lightColorScheme(
    primary = Color(0xFF8A221C),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFEDD8D3),
    onPrimaryContainer = Color(0xFF55120E),
    secondary = Color(0xFF6B5B48),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFE7DCC9),
    onSecondaryContainer = Color(0xFF2A2117),
    tertiary = Color(0xFF765734),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFEEDFC4),
    onTertiaryContainer = Color(0xFF291C06),
    background = EyeCareBackground,
    onBackground = Color(0xFF2B2620),
    surface = Color(0xFFF9F6EF),
    onSurface = Color(0xFF2B2620),
    surfaceVariant = Color(0xFFE9E2D4),
    onSurfaceVariant = Color(0xFF61584D),
    surfaceContainerLowest = Color(0xFFFCFAF5),
    surfaceContainerLow = Color(0xFFECE6D9),
    surfaceContainer = Color(0xFFE5DFD1),
    surfaceContainerHigh = Color(0xFFDDD6C6),
    surfaceContainerHighest = Color(0xFFD6CEBC),
    outline = Color(0xFFCBBFA9),
    outlineVariant = Color(0xFFDDD5C4),
    error = Color(0xFFAE2A20),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFF5DAD5),
    onErrorContainer = Color(0xFF410E0B),
)

/** 松烟夜读：深墨底 + 温暖浅字，避免纯黑刺眼与深色下大红顶栏刺眼。 */
private val DarkColorScheme: ColorScheme = darkColorScheme(
    primary = Color(0xFFE26660),
    onPrimary = Color(0xFF330A08),
    primaryContainer = Color(0xFF5E1B18),
    onPrimaryContainer = Color(0xFFFFDAD6),
    secondary = Color(0xFFD4C4B2),
    onSecondary = Color(0xFF3A2F24),
    secondaryContainer = Color(0xFF3B2F24),
    onSecondaryContainer = Color(0xFFF0E0D0),
    tertiary = Color(0xFFE6C389),
    onTertiary = Color(0xFF422C0A),
    tertiaryContainer = Color(0xFF5A411C),
    onTertiaryContainer = Color(0xFFFFDFA8),
    background = Color(0xFF131211),
    onBackground = Color(0xFFECE7DF),
    surface = Color(0xFF1C1A18),
    onSurface = Color(0xFFECE7DF),
    surfaceVariant = Color(0xFF2B2723),
    onSurfaceVariant = Color(0xFFA8A095),
    surfaceContainerLowest = Color(0xFF0F0E0D),
    surfaceContainerLow = Color(0xFF211F1C),
    surfaceContainer = Color(0xFF272420),
    surfaceContainerHigh = Color(0xFF302C28),
    surfaceContainerHighest = Color(0xFF3B3631),
    outline = Color(0xFF4A443E),
    outlineVariant = Color(0xFF332F2B),
    error = Color(0xFFF2B8B5),
    onError = Color(0xFF601410),
    errorContainer = Color(0xFF8C1D18),
    onErrorContainer = Color(0xFFF9DEDC),
)

private val LightExtendedColors = SiongExtendedColors(
    headerContainer = Color(0xFF8C1D18),
    headerContent = Color(0xFFFFFFFF),
    ipaText = Color(0xFF1F2937),
    cardBorder = Color(0xFFE8E2D8),
    badgeContainer = Color(0xFFF0E7DA),
    badgeContent = Color(0xFF70583A),
    canvasBackground = Color(0xFFF7F4EE),
    canvasGrid = Color(0xFFE3DDD2),
    selectionHalo = Color(0x338C1D18),
    selectionRing = Color(0xFF8C1D18),
    warningContainer = Color(0xFFFDF1D8),
    warningContent = Color(0xFF6B4A0E),
)

private val EyeCareExtendedColors = SiongExtendedColors(
    headerContainer = Color(0xFF7D241E),
    headerContent = Color(0xFFFFFFFF),
    ipaText = Color(0xFF2B2620),
    cardBorder = Color(0xFFDDD4C3),
    badgeContainer = Color(0xFFE5DBC8),
    badgeContent = Color(0xFF5A4A36),
    canvasBackground = Color(0xFFEDE7DA),
    canvasGrid = Color(0xFFD6CDBB),
    selectionHalo = Color(0x337D241E),
    selectionRing = Color(0xFF7D241E),
    warningContainer = Color(0xFFF3E5C3),
    warningContent = Color(0xFF5E410D),
)

private val DarkExtendedColors = SiongExtendedColors(
    headerContainer = Color(0xFF1C1A18),
    headerContent = Color(0xFFECE7DF),
    ipaText = Color(0xFFF3ECE4),
    cardBorder = Color(0xFF302C27),
    badgeContainer = Color(0xFF332D26),
    badgeContent = Color(0xFFCFC3B2),
    canvasBackground = Color(0xFF171513),
    canvasGrid = Color(0xFF2E2A25),
    selectionHalo = Color(0x40E26660),
    selectionRing = Color(0xFFE26660),
    warningContainer = Color(0xFF3C2F14),
    warningContent = Color(0xFFF0C97A),
)

/** 扩展语义色的 CompositionLocal；默认给亮色实例，预览／测试不会缺省崩溃。 */
val LocalSiongColors = staticCompositionLocalOf { LightExtendedColors }

/** 定制排版：优化中文与 IPA 混排的行高与字重层级。 */
val SiongTypography = Typography(
    titleLarge = TextStyle(
        fontSize = 20.sp,
        lineHeight = 26.sp,
        fontWeight = FontWeight.Bold
    ),
    titleMedium = TextStyle(
        fontSize = 16.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.SemiBold
    ),
    titleSmall = TextStyle(
        fontSize = 14.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.SemiBold
    ),
    bodyLarge = TextStyle(
        fontSize = 15.sp,
        lineHeight = 22.sp
    ),
    bodyMedium = TextStyle(
        fontSize = 14.sp,
        lineHeight = 21.sp
    ),
    bodySmall = TextStyle(
        fontSize = 12.5.sp,
        lineHeight = 18.sp
    ),
    labelLarge = TextStyle(
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.Medium
    ),
    labelMedium = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Medium
    ),
    labelSmall = TextStyle(
        fontSize = 11.sp,
        lineHeight = 14.sp,
        fontWeight = FontWeight.Medium
    ),
)

/** 定制圆角：小元素 10dp、卡片 16dp、面板 22dp、大弹窗 28dp。 */
val SiongShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

/**
 * 全 App 主题入口：跟随系统深浅色，提供完整的宣纸白／古籍护眼纸／松烟夜读三套语义色板。
 *
 * 护眼开关在组合里直接读 [LocalDisplayPreferences]（不通过参数传），开关一拨，
 * 所有订阅 [MaterialTheme.colorScheme] 与 [LocalSiongColors] 的界面（含弹窗与全屏页）一起重绘；
 * 深色模式不受护眼开关影响。
 */
@Composable
fun SiongTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    val eyeCare = LocalDisplayPreferences.current.eyeCareEnabled
    val colorScheme = when {
        darkTheme -> DarkColorScheme
        eyeCare -> EyeCareColorScheme
        else -> LightColorScheme
    }
    val extendedColors = when {
        darkTheme -> DarkExtendedColors
        eyeCare -> EyeCareExtendedColors
        else -> LightExtendedColors
    }
    CompositionLocalProvider(LocalSiongColors provides extendedColors) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = SiongTypography,
            shapes = SiongShapes,
            content = content
        )
    }
}

/** 扩展语义色的便捷访问点：`SiongTheme.colors.cardBorder` / `headerContainer` 等。 */
object SiongTheme {
    val colors: SiongExtendedColors
        @Composable
        get() = LocalSiongColors.current
}
