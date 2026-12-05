import fs from "node:fs";

export function createDiskCacheWatcher(cachePath: string, sync: () => Promise<void>) {
	let cacheSyncTimer: ReturnType<typeof setTimeout> | undefined;
	let cacheWatcherActive = false;

	function scheduleDiskSync(): void {
		if (cacheSyncTimer) return;
		cacheSyncTimer = setTimeout(() => {
			cacheSyncTimer = undefined;
			void (async () => {
				try {
					await sync();
				} catch (error) {
					console.error("[subscription-usage] cache sync failed:", error);
				}
			})();
		}, 100);
		cacheSyncTimer.unref?.();
	}

	function onDiskCacheChange(curr: fs.Stats, prev: fs.Stats): void {
		if (curr.mtimeMs !== prev.mtimeMs) scheduleDiskSync();
	}

	function startDiskCacheWatcher(): void {
		if (cacheWatcherActive) return;
		try {
			fs.watchFile(
				cachePath,
				{ interval: 1000, persistent: false },
				onDiskCacheChange,
			);
			cacheWatcherActive = true;
		} catch {
			// Ignore watch error if the cache path is not accessible yet.
		}
	}

	function stopDiskCacheWatcher(): void {
		if (!cacheWatcherActive) return;
		try {
			fs.unwatchFile(cachePath, onDiskCacheChange);
		} catch {
			// Ignore unwatch failure during shutdown.
		}
		cacheWatcherActive = false;
		if (cacheSyncTimer) clearTimeout(cacheSyncTimer);
		cacheSyncTimer = undefined;
	}

	return {
		startDiskCacheWatcher,
		stopDiskCacheWatcher,
		clearPendingSync: () => {
			if (cacheSyncTimer) {
				clearTimeout(cacheSyncTimer);
				cacheSyncTimer = undefined;
			}
		},
	};
}
