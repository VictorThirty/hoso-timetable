/**
 * 页脚：两列（定位与来源署名）+ 底部一行许可与版权说明。
 * 保留许可与归属关键词，不使用间隔点。
 */
export function Footer() {
  return (
    <footer className="hoso-footer">
      <div className="hoso-wrap hoso-footer-grid">
        <div className="hoso-footer-col">
          <p className="ef-eyebrow hoso-footer-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">ANIME TIMETABLE</span>
          </p>
          <p className="hoso-footer-name">放送表</p>
          <p>当季新番与跨季连载作品的每周放送速查。</p>
        </div>

        <div className="hoso-footer-col">
          <p className="ef-eyebrow hoso-footer-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">SOURCES</span>
          </p>
          <p>
            排期与封面来自{' '}
            <a href="https://anilist.co" target="_blank" rel="noopener noreferrer">
              AniList
            </a>
            ，中文名与链接来自{' '}
            <a href="https://github.com/bangumi-data/bangumi-data" target="_blank" rel="noopener noreferrer">
              bangumi-data
            </a>{' '}
            （Bangumi 社区{' '}
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">
              CC BY 4.0
            </a>
            ）。字体{' '}
            <a href="https://fonts.google.com/specimen/Saira" target="_blank" rel="noopener noreferrer">
              Saira
            </a>{' '}
            与{' '}
            <a
              href="https://fonts.google.com/noto/specimen/Noto+Sans+SC"
              target="_blank"
              rel="noopener noreferrer"
            >
              Noto Sans SC
            </a>{' '}
            采用 SIL OFL 1.1 许可。
          </p>
        </div>
      </div>
      <div className="hoso-wrap">
        <p className="hoso-footer-disclaimer">
          非官方个人工具，与 AniList、Bangumi 无隶属关系；封面与作品信息版权归原作者与权利人所有。
        </p>
      </div>
    </footer>
  );
}
