import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Redirect,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { RequestUploadPartsDto } from './dto/request-upload-parts.dto';
import {
  PresignedPartsResponseDto,
  VideoResponseDto,
  VideoUploadResponseDto,
} from './dto/video-response.dto';
import { VideoAsset, VideosService } from './videos.service';

const ERROR_SCHEMA = { $ref: getSchemaPath(ApiErrorEnvelope) };

const REDIRECT_RESPONSE = {
  status: 302,
  description:
    'Redirect to a short-lived presigned URL of the object storage, which answers Range requests with 206 Partial Content',
  headers: {
    Location: {
      description: 'Presigned storage URL',
      schema: { type: 'string', format: 'uri' },
    },
  },
};

interface RedirectTarget {
  url: string;
  statusCode: number;
}

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Pre-registers the video as a draft in the current user channel and returns presigned URLs to upload the file straight to the object storage in parts (multipart upload). The file never goes through the API.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created; upload instructions returned',
    type: VideoUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Channel not found for the current user',
    schema: ERROR_SCHEMA,
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<VideoUploadResponseDto> {
    return this.videosService.createDraft(user.sub, dto);
  }

  @Post(':slug/upload/parts')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Re-sign upload part URLs',
    description:
      'Issues new presigned URLs for the given parts of a pending upload (e.g. when the original URLs expired). Owner only.',
  })
  @ApiResponse({
    status: 200,
    description: 'New part URLs',
    type: PresignedPartsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or part number out of range',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description: 'Video upload is not pending',
    schema: ERROR_SCHEMA,
  })
  async presignUploadParts(
    @CurrentUser() user: JwtPayload,
    @Param('slug') slug: string,
    @Body() dto: RequestUploadPartsDto,
  ): Promise<PresignedPartsResponseDto> {
    return this.videosService.presignUploadParts(
      user.sub,
      slug,
      dto.part_numbers,
    );
  }

  @Post(':slug/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Closes the multipart upload with the uploaded parts and their ETags, checks the final size and queues the video for processing (duration, metadata and thumbnail). The video moves to `processing`. Owner only.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed; processing queued',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or the storage rejected the parts',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description: 'Video upload is not pending',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 422,
    description:
      'Uploaded size differs from the declared size (video marked failed)',
    schema: ERROR_SCHEMA,
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('slug') slug: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<VideoResponseDto> {
    return this.videosService.completeUpload(user.sub, slug, dto.parts);
  }

  @Public()
  @Get(':slug')
  @ApiOperation({
    summary: 'Get a video by its unique URL slug',
    description:
      'Public. Ready videos are visible to anyone. Videos that are still draft, processing or failed are visible only to their owner (send the access token).',
  })
  @ApiResponse({
    status: 200,
    description: 'The video',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: ERROR_SCHEMA,
  })
  async findOne(
    @Param('slug') slug: string,
    @CurrentUser() user: JwtPayload | undefined,
  ): Promise<VideoResponseDto> {
    return this.videosService.findBySlugForViewer(slug, user?.sub);
  }

  @Public()
  @Get(':slug/stream')
  @Redirect()
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Public, ready videos only. Redirects to the storage, which supports Range requests (seek without downloading the whole file).',
  })
  @ApiResponse(REDIRECT_RESPONSE)
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: ERROR_SCHEMA,
  })
  async stream(@Param('slug') slug: string): Promise<RedirectTarget> {
    return this.redirectTo(slug, 'stream');
  }

  @Public()
  @Get(':slug/download')
  @Redirect()
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Public, ready videos only. Redirects to the storage with `Content-Disposition: attachment` and the original file name.',
  })
  @ApiResponse(REDIRECT_RESPONSE)
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: ERROR_SCHEMA,
  })
  async download(@Param('slug') slug: string): Promise<RedirectTarget> {
    return this.redirectTo(slug, 'download');
  }

  @Public()
  @Get(':slug/thumbnail')
  @Redirect()
  @ApiOperation({
    summary: 'Get the video thumbnail',
    description:
      'Public, ready videos only. Redirects to the JPEG generated from a frame of the video.',
  })
  @ApiResponse(REDIRECT_RESPONSE)
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: ERROR_SCHEMA,
  })
  async thumbnail(@Param('slug') slug: string): Promise<RedirectTarget> {
    return this.redirectTo(slug, 'thumbnail');
  }

  private async redirectTo(
    slug: string,
    asset: VideoAsset,
  ): Promise<RedirectTarget> {
    const url = await this.videosService.getAssetUrl(slug, asset);
    return { url, statusCode: HttpStatus.FOUND };
  }
}
