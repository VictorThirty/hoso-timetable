/**
 * 页脚（设计 §5.4）：顶部 1px 墨线，三列（≤720 单列）品牌与定位 / 数据来源与署名 / 运行说明，
 * 底部免责声明。外链一律 target="_blank" rel="noopener noreferrer"；不使用中间点。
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
          <p>个人当季新番周表：按北京时间排进这一周的放送时间表。</p>
        </div>

        <div className="hoso-footer-col">
          <p className="ef-eyebrow hoso-footer-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">SOURCES</span>
          </p>
          <p className="hoso-footer-title">数据来源</p>
          <p>
            排期与封面来自{' '}
            <a href="https://anilist.co" target="_blank" rel="noopener noreferrer">
              AniList
            </a>
            ；中文名与链接来自{' '}
            <a
              href="https://github.com/bangumi-data/bangumi-data"
              target="_blank"
              rel="noopener noreferrer"
            >
              bangumi-data
            </a>
            （Bangumi 社区，{' '}
            <a
              href="https://creativecommons.org/licenses/by/4.0/"
              target="_blank"
              rel="noopener noreferrer"
            >
              CC BY 4.0
            </a>
            ）。
          </p>
          <p>
            字体{' '}
            <a
              href="https://fonts.google.com/specimen/Saira"
              target="_blank"
              rel="noopener noreferrer"
            >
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
            以 SIL OFL 1.1 许可自托管。
          </p>
        </div>

        <div className="hoso-footer-col">
          <p className="ef-eyebrow hoso-footer-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">RUNTIME</span>
          </p>
          <p className="hoso-footer-title">运行说明</p>
          <p>每天 04:00（北京时间）自动刷新 / 数据保存在本机</p>
        </div>
      </div>
      <div className="hoso-wrap">
        <p className="hoso-footer-disclaimer">
          本工具为个人使用，与 AniList、Bangumi 无隶属关系；封面与作品信息版权归原作者与权利人所有。
        </p>
      </div>
    </footer>
  );
}
