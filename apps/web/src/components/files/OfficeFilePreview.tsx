import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { lazy, Suspense, useState } from "react";

import { FileSurfaceLoading, FileSurfaceNotice } from "./fileSurfaceChrome";

// Studio displays a paper with PDF.js. Keep the separate Office WebAssembly
// engines and their font packs out of that desktop bundle.
const OfficeViewer = import.meta.env.VITE_STUDIO_VERSION ? null : lazy(() => import("./OfficeViewer"));

export function OfficeFilePreview(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: OfficePreviewKind;
  readonly sizeBytes?: number;
  readonly isLocalFile?: boolean;
}) {
  const [loadAnyway, setLoadAnyway] = useState(false);
  if (!OfficeViewer)
    return <FileSurfaceNotice>Open {props.name} in its associated app to view this attachment.</FileSurfaceNotice>;
  const allowLargeFile = props.isLocalFile === true || loadAnyway;
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <OfficeViewer
        key={JSON.stringify([props.src, props.kind, props.sizeBytes, allowLargeFile])}
        {...props}
        allowLargeFile={allowLargeFile}
        onLoadAnyway={() => setLoadAnyway(true)}
      />
    </Suspense>
  );
}
