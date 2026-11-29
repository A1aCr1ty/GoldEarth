import { useNavigate } from 'react-router-dom';
import { BlacklistManager } from '../components/settings/BlacklistManager';
import { Icon } from '../components/ui/Icon';

export function BlacklistPage() {
  const navigate = useNavigate();

  return (
    <div className="content-col settings-page blacklist-page">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)} aria-label="返回">
          <Icon name="back" size={20} />
        </button>
        <span className="title">黑名单管理</span>
      </header>
      <section className="settings-section">
        <div className="settings-card">
          <div className="settings-card-head">
            <div>
              <h2>已拉黑的作者</h2>
              <p>移出黑名单后，该作者的内容可以重新出现在信息流中。</p>
            </div>
            <Icon name="block" size={20} />
          </div>
          <BlacklistManager />
        </div>
      </section>
    </div>
  );
}
