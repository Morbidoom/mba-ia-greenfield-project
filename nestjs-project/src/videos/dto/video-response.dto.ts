import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class VideoMetadataDto {
  @ApiProperty({ nullable: true, example: 'mov,mp4,m4a,3gp,3g2,mj2' })
  format_name: string | null;

  @ApiProperty({ nullable: true, example: 1_048_576 })
  bit_rate: number | null;

  @ApiProperty({ nullable: true, example: 'h264' })
  video_codec: string | null;

  @ApiProperty({ nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({ nullable: true, example: 29.97 })
  frame_rate: number | null;
}

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    example: 'aZ3kP9xQ2mB',
    description: 'Unique public id used in every video URL',
  })
  slug: string;

  @ApiProperty({ format: 'uuid' })
  channel_id: string;

  @ApiProperty({ example: 'Meu primeiro vídeo' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ example: 'ferias.mp4' })
  original_file_name: string;

  @ApiProperty({ example: 'video/mp4' })
  mime_type: string;

  @ApiProperty({ example: 734003200 })
  size_bytes: number;

  @ApiProperty({ nullable: true, example: 125.48 })
  duration_seconds: number | null;

  @ApiProperty({ nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiProperty({ nullable: true, example: null })
  processing_error: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  processed_at: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: Date;

  @ApiProperty({
    nullable: true,
    example: '/videos/aZ3kP9xQ2mB/stream',
    description: 'Set only when status is ready',
  })
  stream_url: string | null;

  @ApiProperty({
    nullable: true,
    example: '/videos/aZ3kP9xQ2mB/download',
    description: 'Set only when status is ready',
  })
  download_url: string | null;

  @ApiProperty({
    nullable: true,
    example: '/videos/aZ3kP9xQ2mB/thumbnail',
    description: 'Set only when status is ready',
  })
  thumbnail_url: string | null;
}

export class PresignedPartDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({
    description:
      'Presigned PUT URL for this part (send the raw bytes, keep the ETag response header)',
  })
  url: string;
}

export class UploadInstructionsDto {
  @ApiProperty({
    example: 67108864,
    description: 'Size of every part except the last one',
  })
  part_size: number;

  @ApiProperty({ example: 12 })
  part_count: number;

  @ApiProperty({ type: String, format: 'date-time' })
  expires_at: string;

  @ApiProperty({ type: [PresignedPartDto] })
  parts: PresignedPartDto[];
}

export class VideoUploadResponseDto {
  @ApiProperty({ type: VideoResponseDto })
  video: VideoResponseDto;

  @ApiProperty({ type: UploadInstructionsDto })
  upload: UploadInstructionsDto;
}

export class PresignedPartsResponseDto {
  @ApiProperty({ type: String, format: 'date-time' })
  expires_at: string;

  @ApiProperty({ type: [PresignedPartDto] })
  parts: PresignedPartDto[];
}
