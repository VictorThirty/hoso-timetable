import { useState } from 'react';

export type CoverWidth = 44 | 'detail';
export type CoverHeight = 62 | 'detail';

export interface CoverProps {
  cover: string | null;
  title: string;
  width: CoverWidth;
  height: CoverHeight;
  /** 列表封面与相邻标题重复，当装饰处理（alt=""、占位 aria-hidden）；详情为内容图像。 */
  decorative: boolean;
  /** 仅列表首条可见行：fetchpriority="high"。 */
  priority?: boolean;
}

/**
 * 封面：固定宽高比；空值或加载失败时落到斜线纹占位（居中“//”），不裂图、不撑高。
 * 装饰模式（列表）：img alt=""，占位 aria-hidden；内容模式（详情）：img alt="《作品》封面"，
 * 占位 role="img" + aria-label="暂无封面"。
 */
export function Cover({ cover, title, width, height, decorative, priority = false }: CoverProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const detail = width === 'detail' || height === 'detail';
  const sizeClass = detail ? ' is-detail' : '';
  const showPlaceholder = cover === null || cover === '' || failedSrc === cover;

  if (showPlaceholder) {
    return (
      <span
        className={`hoso-cover hoso-cover-empty${sizeClass}`}
        role={decorative ? undefined : 'img'}
        aria-label={decorative ? undefined : '暂无封面'}
        aria-hidden={decorative ? true : undefined}
      >
        <span className="hoso-cover-mark" aria-hidden="true">
          //
        </span>
      </span>
    );
  }

  return (
    <img
      className={`hoso-cover${sizeClass}`}
      src={cover}
      alt={decorative ? '' : `《${title}》封面`}
      width={detail ? 220 : width}
      height={detail ? 330 : height}
      loading="lazy"
      decoding="async"
      fetchPriority={priority ? 'high' : undefined}
      onError={() => setFailedSrc(cover)}
    />
  );
}
