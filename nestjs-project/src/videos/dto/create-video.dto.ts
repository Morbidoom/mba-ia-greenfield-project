import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_VIDEO_SIZE_BYTES,
  VIDEO_FILE_NAME_MAX_LENGTH,
  VIDEO_TITLE_MAX_LENGTH,
} from '../videos.constants';

export class CreateVideoDto {
  /** Video title shown on the watch page. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(VIDEO_TITLE_MAX_LENGTH)
  title: string;

  /** Original file name, used as the download file name. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(VIDEO_FILE_NAME_MAX_LENGTH)
  file_name: string;

  /** MIME type of the file that will be uploaded. */
  @IsIn(ALLOWED_VIDEO_MIME_TYPES)
  content_type: string;

  /** Exact file size in bytes (max 10 GiB). */
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  size_bytes: number;
}
