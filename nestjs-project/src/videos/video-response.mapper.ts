import { Video, VideoStatus } from './entities/video.entity';
import { VideoResponseDto } from './dto/video-response.dto';
import { VIDEO_ROUTES } from './videos.constants';

export function toVideoResponse(video: Video): VideoResponseDto {
  const ready = video.status === VideoStatus.READY;
  return {
    id: video.id,
    slug: video.slug,
    channel_id: video.channel_id,
    title: video.title,
    status: video.status,
    original_file_name: video.original_file_name,
    mime_type: video.mime_type,
    size_bytes: video.size_bytes,
    duration_seconds: video.duration_seconds,
    width: video.width,
    height: video.height,
    metadata: video.metadata,
    processing_error: video.processing_error,
    processed_at: video.processed_at,
    created_at: video.created_at,
    updated_at: video.updated_at,
    stream_url: ready ? VIDEO_ROUTES.stream(video.slug) : null,
    download_url: ready ? VIDEO_ROUTES.download(video.slug) : null,
    thumbnail_url:
      ready && video.thumbnail_key ? VIDEO_ROUTES.thumbnail(video.slug) : null,
  };
}
