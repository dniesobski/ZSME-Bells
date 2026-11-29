import React from 'react';
import {
  Sun,
  CloudSun,
  Cloud,
  CloudFog,
  CloudRain,
  CloudSnow,
  CloudLightning,
} from 'lucide-react';
import { TvDateFormat, TvWeatherIconType } from '../types/bell';

export function formatTvDate(date: Date, format: TvDateFormat = 'full'): string {
  if (format === 'numeric') {
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yyyy = date.getFullYear();
    return `${dd}.${mm}.${yyyy}`;
  }
  if (format === 'short') {
    return date.toLocaleDateString('pl-PL', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }
  return date.toLocaleDateString('pl-PL', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export const TvWeatherIcon: React.FC<{
  type: TvWeatherIconType;
  className?: string;
}> = ({ type, className = 'w-4 h-4' }) => {
  switch (type) {
    case 'sun':
      return <Sun className={`${className} text-amber-400`} />;
    case 'partly_cloudy':
      return <CloudSun className={`${className} text-amber-300`} />;
    case 'fog':
      return <CloudFog className={`${className} text-slate-300`} />;
    case 'rain':
      return <CloudRain className={`${className} text-sky-400`} />;
    case 'snow':
      return <CloudSnow className={`${className} text-cyan-200`} />;
    case 'storm':
      return <CloudLightning className={`${className} text-yellow-300`} />;
    case 'cloud':
    default:
      return <Cloud className={`${className} text-slate-300`} />;
  }
};
