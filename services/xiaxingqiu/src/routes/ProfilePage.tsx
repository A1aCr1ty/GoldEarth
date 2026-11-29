import { useNavigate, useParams } from 'react-router-dom';
import { ProfileBody } from '../components/profile/ProfileBody';
import { Icon } from '../components/ui/Icon';

export function ProfilePage() {
  const { id: userId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  return (
    <div className="content-col profile-page">
      <ProfileBody
        userId={userId}
        topbarRight={
          <div className="topbar-actions">
            <button
              className="icon-btn"
              title="搜索 TA 的帖子和回复"
              aria-label="搜索 TA 的帖子和回复"
              onClick={() => {
                if (userId) navigate(`/u/${encodeURIComponent(userId)}/search`);
              }}
            >
              <Icon name="search" size={19} />
            </button>
          </div>
        }
      />
    </div>
  );
}
