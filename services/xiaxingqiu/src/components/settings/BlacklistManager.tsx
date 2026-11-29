import { useNavigate } from 'react-router-dom';
import { useToast } from '../../hooks/useToast';
import { useBlacklist, useUnblockUser } from '../../api/queries/users';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { Empty, ErrorBox, Spinner } from '../ui/Feedback';

export function BlacklistManager({ preview = false }: { preview?: boolean }) {
  const navigate = useNavigate();
  const toast = useToast();
  const list = useBlacklist();
  const unblock = useUnblockUser();
  const users = list.data ?? [];

  const remove = (id: string, nickname: string) => {
    unblock.mutate(id, {
      onSuccess: () => toast(`已将 ${nickname} 移出黑名单`),
      onError: (error) => toast(`操作失败：${(error as Error).message}`),
    });
  };

  if (list.isLoading) return <Spinner />;
  if (list.isError) return <ErrorBox message={(list.error as Error).message} error={list.error} onRetry={() => void list.refetch()} />;
  if (!users.length) return <Empty text="黑名单为空" />;

  const visibleUsers = preview ? users.slice(0, 5) : users;

  return (
    <div className="blacklist-list">
      {visibleUsers.map((user) => (
        <div className="blacklist-item" key={user.id}>
          <Avatar name={user.nickname} url={user.avatar} userId={user.id} size={42} />
          <div className="blacklist-user">
            <strong>{user.nickname}</strong>
            <span>ID: {user.id}</span>
          </div>
          <Button variant="secondary" size="sm" disabled={unblock.isPending} onClick={() => remove(user.id, user.nickname)}>
            移出
          </Button>
        </div>
      ))}
      {preview && (users.length > visibleUsers.length || list.hasNextPage) ? (
        <Button variant="text" onClick={() => navigate('/settings/blacklist')}>
          查看更多黑名单
        </Button>
      ) : null}
      {!preview && list.hasNextPage ? (
        <Button variant="text" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          {list.isFetchingNextPage ? '加载中…' : '加载更多'}
        </Button>
      ) : null}
    </div>
  );
}
