"use client";

import { useEffect, useRef, type VideoHTMLAttributes } from "react";

/** Keep native controls; returning to the page never resumes playback by itself. */
export function VisibleVideo(props: VideoHTMLAttributes<HTMLVideoElement>) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let visible = false;
    // El iPhone abre su propio reproductor: la página no se entera, solo lo dice el video.
    let enPantallaDelIphone = false;
    const pauseWhenHidden = () => {
      const fullscreen = document.fullscreenElement;
      const isFullscreen = fullscreen === video || Boolean(fullscreen?.contains(video)) || enPantallaDelIphone
        || (video as HTMLVideoElement & { webkitDisplayingFullscreen?: boolean }).webkitDisplayingFullscreen === true;
      if (document.visibilityState !== "visible" || (!visible && !isFullscreen)) video.pause();
    };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0);
      pauseWhenHidden();
    }, { threshold: [0] });
    if (observer) observer.observe(video);
    else visible = true;
    document.addEventListener("visibilitychange", pauseWhenHidden);
    const pause = () => video.pause();
    window.addEventListener("pagehide", pause);
    video.addEventListener("play", pauseWhenHidden);
    const alAbrirla = () => { enPantallaDelIphone = true; };
    const alCerrarla = () => {
      enPantallaDelIphone = false;
      // Lo último que se supo es de cuando estaba tapado: al volver a observarlo, dice si se ve ahora.
      observer?.unobserve(video);
      observer?.observe(video);
    };
    video.addEventListener("webkitbeginfullscreen", alAbrirla);
    video.addEventListener("webkitendfullscreen", alCerrarla);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", pauseWhenHidden);
      window.removeEventListener("pagehide", pause);
      video.removeEventListener("play", pauseWhenHidden);
      video.removeEventListener("webkitbeginfullscreen", alAbrirla);
      video.removeEventListener("webkitendfullscreen", alCerrarla);
      video.pause();
    };
  }, [props.src]);
  return <video {...props} ref={ref} />;
}
