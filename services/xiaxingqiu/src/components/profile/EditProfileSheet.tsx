import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import { EP } from '../../api/endpoints';
import { countChars, mediaUrl, userFields } from '../../api/normalize';
import type { Raw } from '../../api/types';
import { uploadImageFile } from '../../api/upload';
import { useUpdateProfile } from '../../api/queries/users';
import { useToast } from '../../hooks/useToast';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { Avatar } from '../ui/Avatar';

interface Props {
  open: boolean;
  onClose: () => void;
  userId: string;
}

export function EditProfileSheet({ open, onClose, userId }: Props) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const detail = useQuery({
    queryKey: ['profile', 'detail', userId],
    enabled: open && !!userId,
    queryFn: () => apiGet<Raw>(EP.user(userId)),
  });
  const update = useUpdateProfile(userId);
  const [nickname, setNickname] = useState('');
  const [bio, setBio] = useState('');
  const [avatar, setAvatar] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (!open || !detail.data) return;
    const u = userFields(detail.data, userId);
    setNickname(u.nickname === '用户' ? '' : u.nickname);
    setBio(u.bio);
    setAvatar(u.avatar);
    setPreview(null);
  }, [detail.data, open, userId]);

  useEffect(() => () => {
    if (preview?.startsWith('blob:')) URL.revokeObjectURL(preview);
  }, [preview]);

  const chooseAvatar = async (file: File) => {
    const localPreview = URL.createObjectURL(file);
    setPreview(localPreview);
    setUploading(true);
    try {
      const asset = await uploadImageFile(file, 'avatar');
      const url = mediaUrl(asset) || mediaUrl(asset.asset as Raw | undefined);
      if (!url) throw new Error('头像上传后没有返回图片地址');
      setAvatar(url);
      setPreview(null);
      URL.revokeObjectURL(localPreview);
    } catch (error) {
      URL.revokeObjectURL(localPreview);
      setPreview(null);
      toast(`头像上传失败：${(error as Error).message}`);
    } finally {
      setUploading(false);
    }
  };

  const submit = () => {
    const nextNickname = nickname.trim();
    const nextBio = bio.trim();
    if (!nextNickname) return toast('昵称不能为空');
    if (countChars(nextNickname) > 20) return toast('昵称最多 20 个字');
    if (countChars(nextBio) > 60) return toast('简介最多 60 个字');
    update.mutate(
      { avatar, nickname: nextNickname, bio: nextBio },
      {
        onSuccess: () => {
          toast('资料已更新');
          onClose();
        },
        onError: (error) => toast(`保存失败：${(error as Error).message}`),
      },
    );
  };

  return (
    <Modal open={open} onClose={onClose} className="edit-profile-modal" ariaLabel="编辑资料">
      <div className="sheet edit-profile-sheet">
        <header className="sheet-head">
          <button className="link" onClick={onClose}>取消</button>
          <span className="title">编辑资料</span>
          <Button variant="primary" size="sm" disabled={detail.isLoading || uploading || update.isPending} onClick={submit}>
            {update.isPending ? '保存中…' : '保存'}
          </Button>
        </header>

        {detail.isLoading ? <div className="loading">加载中…</div> : null}
        {detail.isError ? <div className="error">资料加载失败，请关闭后重试</div> : null}
        {!detail.isLoading && !detail.isError ? (
          <div className="edit-profile-form">
            <button className="edit-avatar-button" onClick={() => fileRef.current?.click()} disabled={uploading}>
              <Avatar name={nickname || '用户'} url={preview || avatar} size={76} />
              <span>{uploading ? '上传中…' : '更换头像'}</span>
            </button>
            <input ref={fileRef} hidden type="file" accept="image/*" onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void chooseAvatar(file);
              event.currentTarget.value = '';
            }} />

            <label className="form-field">
              <span>昵称</span>
              <input className="c-input" value={nickname} maxLength={20} onChange={(event) => setNickname(event.target.value)} placeholder="请输入昵称" />
              <small>{countChars(nickname)}/20</small>
            </label>
            <label className="form-field">
              <span>简介</span>
              <textarea className="c-input" value={bio} maxLength={60} rows={4} onChange={(event) => setBio(event.target.value)} placeholder="介绍一下自己" />
              <small>{countChars(bio)}/60</small>
            </label>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
