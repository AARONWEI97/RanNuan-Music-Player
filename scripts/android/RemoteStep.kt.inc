// RanNuan: remote keys are consumed once, even if the JS event loop is suspended.
    private var stepJob: Job? = null
    private var stepAnchor: Track? = null
    private var stepOffset = 0
    private var stepWake: android.os.PowerManager.WakeLock? = null

    private fun cancelSteps() {
        stepJob?.cancel()
        stepJob = null
        stepOffset = 0
        stepAnchor = null
    }

    private fun remoteStep(by: Int) {
        if (!::player.isInitialized) return
        val current = tracks.getOrNull(player.currentIndex) ?: return
        if (stepAnchor !== current) cancelSteps()
        stepAnchor = current
        stepOffset += by
        stepJob?.cancel()
        // Hold the CPU only for this short interaction. Never light up the display.
        runCatching {
            val power = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
            val lock = stepWake ?: power.newWakeLock(
                android.os.PowerManager.PARTIAL_WAKE_LOCK, "RanNuan:MediaKey"
            ).apply { setReferenceCounted(false); stepWake = this }
            lock.acquire(6000L)
        }
        stepJob = scope.launch {
            delay(180L)
            val delta = stepOffset
            stepOffset = 0
            stepAnchor = null
            val from = player.currentIndex
            if (delta == 0 || tracks.getOrNull(from) !== current) return@launch
            val destination = from + delta
            if (destination in tracks.indices) {
                try {
                    skip(destination)
                    return@launch
                } catch (e: Exception) {
                    Timber.w(e, "Media key jump failed")
                }
            }
            // Only a missing native target needs JS resolution. Discard delayed batches after wake.
            emit(if (delta > 0) MusicEvents.BUTTON_SKIP_NEXT else MusicEvents.BUTTON_SKIP_PREVIOUS,
                Bundle().apply {
                    putInt("steps", delta)
                    putString("anchor", current.originalItem?.getString("id"))
                    putDouble("sentAt", System.currentTimeMillis().toDouble())
                })
        }
    }
