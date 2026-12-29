import { useState } from 'preact/hooks';
import { clearToken, getRepo, setRepo, setToken, verifyAccess } from '../lib/github';

const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new?name=GitShelf&contents=write&actions=read';

export function Login({ onDone }) {
  const [token, setTokenValue] = useState('');
  const [repo, setRepoValue] = useState(getRepo);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo.trim())) {
      setError('存储仓库要写成「用户名/仓库名」。');
      return;
    }
    setBusy(true);
    setError('');
    setRepo(repo.trim());
    setToken(token.trim(), { remember });
    try {
      await verifyAccess();
      onDone();
    } catch (failure) {
      clearToken();
      setError(failure.message);
      setBusy(false);
    }
  };

  return (
    <main class="login">
      <form class="login-card" onSubmit={submit}>
        <h1>GitShelf 文件</h1>
        <p>文件存在你的私有仓库里，用 GitHub 令牌打开。</p>
        <label class="field-label">
          GitHub 令牌
          <input class="field" type="password" value={token} onInput={(event) => setTokenValue(event.target.value)} placeholder="github_pat_…" autocomplete="current-password" autofocus required />
        </label>
        <label class="field-label">
          存储仓库
          <input class="field" value={repo} onInput={(event) => setRepoValue(event.target.value)} placeholder="用户名/gitshelf-files" autocomplete="off" spellcheck={false} required />
        </label>
        <label class="check-line">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
          <span>在这台设备上记住<small>令牌会存在浏览器里，公用电脑不要勾选</small></span>
        </label>
        {error && <p class="form-error" role="alert">{error}</p>}
        <button class="btn btn-primary btn-wide" type="submit" disabled={busy}>{busy ? '正在验证…' : '打开'}</button>
        <details>
          <summary>怎么创建令牌？</summary>
          <ol>
            <li>打开 <a href={TOKEN_URL} target="_blank" rel="noopener noreferrer">GitHub 令牌页面</a>，权限已经预先填好。</li>
            <li>「Repository access」选「Only select repositories」，勾选存储仓库；要同步到 Obsidian，再勾选 obsidian-vault。</li>
            <li>确认 Contents 是 Read and write，Actions 是 Read-only，然后生成并粘贴到上面。</li>
          </ol>
        </details>
      </form>
    </main>
  );
}
