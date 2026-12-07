import { useEffect, useState } from 'react';
import type { SourceInfo } from '../api';

const MAX_SIZE = 240;

/** Shows the chosen file as the browser renders it, before anything is converted. */
export function SourcePreview({ file, info }: { file: File; info: SourceInfo | null }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    setFailed(false);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  if (!url || /\.zip$/i.test(file.name)) return null;
  const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/i.test(file.name);
  if (failed) {
    return <p className="hint">Your browser can't preview this {isVideo ? 'video' : 'image'} format, but it can still be converted.</p>;
  }
  if (isVideo) {
    return <video className="source-preview" src={url} controls muted loop autoPlay playsInline onError={() => setFailed(true)} />;
  }
  // Small images (pixel art) are scaled up with hard edges so they stay readable.
  const scale = info?.width && info.height ? Math.max(1, Math.floor(MAX_SIZE / Math.max(info.width, info.height))) : 1;
  return (
    <img
      className={`source-preview${scale > 1 ? ' pixelated' : ''}`}
      src={url}
      alt="Original file"
      style={scale > 1 && info?.width ? { width: info.width * scale } : undefined}
      onError={() => setFailed(true)}
    />
  );
}
