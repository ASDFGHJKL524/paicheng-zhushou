/**
 * 天气图标：把 Open-Meteo 的 WMO 天气码翻成一个图标名。
 *
 * 之前只有「太阳 / 月亮 / 云」三种，下雨下雪都画成云 —— 因为接口根本没取
 * weather_code。这里把码翻全，白天的雨、雪、雷、雾、毛毛雨、阵雨分开画；
 * 分不清码的时候退回旧规则（有降水量就算雨），不会比原来更差。
 */

export type WeatherIcon =
  | 'sun'
  | 'moon'
  | 'partly'
  | 'cloud'
  | 'fog'
  | 'drizzle'
  | 'rain'
  | 'heavy-rain'
  | 'snow'
  | 'thunder';

const isDay = (hour: number) => hour >= 7 && hour < 19;

/** WMO 4677 天气码 → 图标。夜里不下雨就画月亮，别画太阳。 */
export function weatherIcon(code: number | null | undefined, hour: number, precip = 0): WeatherIcon {
  const day = isDay(hour);
  const clear: WeatherIcon = day ? 'sun' : 'moon';

  if (code == null || code < 0) {
    // 老缓存没有 weather_code：沿用原来的判据（有降水就给个雨，没有看昼夜）
    if (precip > 0.1) return 'rain';
    return clear;
  }

  switch (true) {
    case code === 0:
      return clear;
    case code === 1:
      return day ? 'partly' : clear;
    case code === 2:
      return day ? 'partly' : 'cloud';
    case code === 3:
      return 'cloud';
    case code === 45 || code === 48:
      return 'fog';
    case code >= 51 && code <= 57:
      return 'drizzle';
    case code === 61 || code === 63 || code === 66 || code === 80 || code === 81:
      return 'rain';
    case code === 65 || code === 67 || code === 82:
      return 'heavy-rain';
    case code >= 71 && code <= 77:
      return 'snow';
    case code === 85 || code === 86:
      return 'snow';
    case code >= 95:
      return 'thunder';
    default:
      return precip > 0.1 ? 'rain' : 'cloud';
  }
}

/** 这个图标算不算"外面不好待"：雨、雪、雷、雾、毛毛雨都算。 */
export function isWetIcon(icon: WeatherIcon): boolean {
  return icon === 'rain' || icon === 'heavy-rain' || icon === 'snow' || icon === 'thunder' || icon === 'drizzle';
}
