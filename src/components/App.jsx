import { useState } from 'preact/hooks';
import { clearToken, getToken } from '../lib/github';
import { resetLibrary } from '../lib/library';
import { useTheme } from '../hooks/useTheme';
import { FileManager } from './FileManager';
import { Login } from './Login';

export function App() {
  const [signedIn, setSignedIn] = useState(() => Boolean(getToken()));
  const [theme, toggleTheme] = useTheme();
  const logout = () => {
    clearToken();
    resetLibrary();
    setSignedIn(false);
  };
  return signedIn
    ? <FileManager theme={theme} onToggleTheme={toggleTheme} onLogout={logout} />
    : <Login onDone={() => setSignedIn(true)} />;
}
