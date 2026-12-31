// The production icon, as GitHub shows the T3 Code app, whatever this build's channel.
import appIconUrl from "../../../../assets/prod/t3-black-web-apple-touch-180.png";
import { T3Wordmark } from "./T3Wordmark";

export function T3AppIcon(props: { readonly className?: string }) {
  if (import.meta.env.VITE_STUDIO_VERSION) {
    return <T3Wordmark className={props.className} aria-hidden />;
  }
  return <img src={appIconUrl} alt="" className={props.className} />;
}
