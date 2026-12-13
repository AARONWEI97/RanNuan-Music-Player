@ReactMethod
    fun readLocalAudio(uriString: String, version: String, promise: Promise) {
        // Limit metadata decoders when rapidly scrolling through large libraries.
        scope.launch(kotlinx.coroutines.Dispatchers.IO) {
            val result = Arguments.createMap()
            try {
                val uri = android.net.Uri.parse(uriString)
                require(uri.scheme == "file" || uri.scheme == "content")
                val digest = java.security.MessageDigest.getInstance("SHA-256")
                    .digest((uriString + "|" + version).toByteArray())
                val name = android.util.Base64.encodeToString(digest,
                    android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP)
                val dir = java.io.File(context.cacheDir, "local-audio-art").apply { mkdirs() }
                val file = java.io.File(dir, name + ".jpg")
                val reader = android.media.MediaMetadataRetriever()
                try {
                    reader.setDataSource(context, uri)
                    fun text(key: String, field: Int) {
                        reader.extractMetadata(field)?.trim()?.takeIf { it.isNotEmpty() && it != "<unknown>" }
                            ?.let { result.putString(key, it) }
                    }
                    text("title", android.media.MediaMetadataRetriever.METADATA_KEY_TITLE)
                    text("artist", android.media.MediaMetadataRetriever.METADATA_KEY_ARTIST)
                    text("album", android.media.MediaMetadataRetriever.METADATA_KEY_ALBUM)
                    reader.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)
                        ?.toDoubleOrNull()?.let { result.putDouble("duration", it) }
                    if (!file.exists()) {
                        val bytes = reader.embeddedPicture
                        val picture = if (bytes != null) {
                            val opts = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
                            android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                            opts.inJustDecodeBounds = false
                            while (maxOf(opts.outWidth, opts.outHeight) / opts.inSampleSize.coerceAtLeast(1) > 1024) {
                                opts.inSampleSize = opts.inSampleSize.coerceAtLeast(1) * 2
                            }
                            android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                        } else if (android.os.Build.VERSION.SDK_INT >= 29 && uri.scheme == "content") {
                            context.contentResolver.loadThumbnail(uri, android.util.Size(640, 640), null)
                        } else null
                        if (picture != null) {
                            val temp = java.io.File.createTempFile("thumb", ".tmp", dir)
                            try {
                                if (temp.outputStream().use { picture.compress(android.graphics.Bitmap.CompressFormat.JPEG, 86, it) }) {
                                    temp.renameTo(file)
                                }
                            } finally {
                                picture.recycle()
                                temp.delete()
                            }
                        }
                    }
                    if (file.length() > 0) result.putString("artwork", android.net.Uri.fromFile(file).toString())
                } finally {
                    reader.release()
                }
            } catch (_: Exception) {
                // Missing tags, deleted tracks and unsupported providers keep the filename fallback.
            }
            promise.resolve(result)
        }
    }
