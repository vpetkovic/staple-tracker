/**
 * A component loaded with the chunk that needs it, not with the page.
 *
 * The page opens on Tasks. Every other view, the detail drawer and the dialogs are code
 * nobody runs until they ask for it, and holding them in the first bundle made the first
 * paint wait on all of it. `lazyNamed` keeps the module's own export name and registers the
 * chunk with `preloadLazySurfaces`, which the page calls once it is idle: the first paint
 * does not wait for any of it, and by the time somebody opens a dialog or a view its code
 * is usually already here.
 *
 * NOT `React.lazy`. A lazy component suspends, and React holds a revealed Suspense boundary
 * back by up to 300ms after its fallback committed, so a dialog whose chunk landed in 20ms
 * still appeared a third of a second late. This one renders `fallback` while its chunk is
 * on the way and itself the moment it arrives; once arrived, it renders in the same pass as
 * the click that opened it. A chunk that cannot load throws from render, into the
 * surface's error boundary, and the next mount tries again.
 */
import { createElement, useEffect, useState, type ComponentType, type ReactNode } from "react";

type PropsOf<C> = C extends ComponentType<infer P> ? P : never;

export interface LazyComponent<P> {
  Component: ComponentType<P>;
  preload: () => Promise<unknown>;
}

const surfaces: (() => Promise<unknown>)[] = [];

export function lazyNamed<M, K extends keyof M>(
  load: () => Promise<M>,
  name: K,
  fallback: ReactNode = null,
): LazyComponent<PropsOf<M[K]>> {
  type P = PropsOf<M[K]>;
  let pending: Promise<M> | null = null;
  let loaded: ComponentType<P> | null = null;
  // A failed download is not remembered, so the next ask tries again.
  const preload = () =>
    (pending ??= load().then(
      (module) => {
        loaded = module[name] as ComponentType<P>;
        return module;
      },
      (error: unknown) => {
        pending = null;
        throw error;
      },
    ));
  const Component = (props: P) => {
    const [, arrived] = useState(0);
    const [failure, setFailure] = useState<unknown>(null);
    const ready = loaded;
    useEffect(() => {
      if (ready) return;
      if (loaded) {
        arrived((n) => n + 1);
        return;
      }
      let alive = true;
      preload().then(
        () => alive && arrived((n) => n + 1),
        (error: unknown) => alive && setFailure(() => error),
      );
      return () => {
        alive = false;
      };
    }, [ready]);
    if (failure !== null) throw failure;
    return ready ? createElement(ready as unknown as ComponentType<object>, props as object) : fallback;
  };
  Component.displayName = `Lazy(${String(name)})`;
  surfaces.push(preload);
  return { Component, preload };
}

/** Start every lazy surface's download. Failures are left to the surface itself. */
export function preloadLazySurfaces(): void {
  for (const preload of surfaces) void preload().catch(() => {});
}

const viewPreloaders = new Map<string, () => Promise<unknown>>();

/** Register view-level chunk preloaders so navigation chrome can preload on pointer/focus intent. */
export function registerViewPreloaders(map: Readonly<Record<string, (() => Promise<unknown>) | undefined>>): void {
  for (const [view, load] of Object.entries(map)) {
    if (load) viewPreloaders.set(view, load);
  }
}

/** Preload a single lazy view's chunk on user intent (hover/focus). No-op for eager or unknown views. */
export function preloadView(view: string): void {
  void viewPreloaders.get(view)?.().catch(() => {});
}

/** Run `task` once the page has nothing better to do (or after `timeout` ms at the latest). */
export function whenIdle(task: () => void, timeout = 2000): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(task, { timeout });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(task, timeout);
  return () => window.clearTimeout(id);
}
