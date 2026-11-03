import { CreditMaximumDto } from '../credits/credit-maximum.dto.js';
import { attachment } from './utils/audio-storage-names.js';
import { Body, Controller, Get, Param, ParseIntPipe, Post, Req, UseGuards } from '@nestjs/common';
import { audioGenerationService } from './audio-generation.service.js';
import type { AuthenticatedRequest } from '../common/interfaces/authenticated-request.interface.js';
import { Res, Headers, HttpStatus, StreamableFile, BadRequestException } from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { AuthGuard } from '../auth/auth.guard.js';
import { StorageService } from '../storage/storage.service.js';
@Controller('audio-generation')
@UseGuards(AuthGuard)
export class AudioGenerationController {
	constructor(
		private readonly audioGenerationService: audioGenerationService,
		private readonly storageService: StorageService
	) {}

	@Post('stories/:storyId/jobs')
	async createJob(
		@Param('storyId', ParseIntPipe) storyId: number,
		@Req() req: AuthenticatedRequest,
		@Body() dto: CreditMaximumDto
	) {
		const job = await this.audioGenerationService.createGenerationJob(storyId, req.user.id, dto?.maxCredits);

		this.audioGenerationService.startGenerationInBackground(job.id);

		return job;
	}

	@Get('stories/:storyId/jobs/latest')
	getLatestJob(@Param('storyId', ParseIntPipe) storyId: number, @Req() req: AuthenticatedRequest) {
		return this.audioGenerationService.getLatestStoryJob(storyId, req.user.id);
	}

	@Get('jobs/:jobId')
	getJob(@Param('jobId', ParseIntPipe) jobId: number, @Req() req: AuthenticatedRequest) {
		return this.audioGenerationService.getGenerationJob(jobId, req.user.id);
	}

	@Post('jobs/:jobId/cancel')
	cancelJob(@Param('jobId', ParseIntPipe) jobId: number, @Req() req: AuthenticatedRequest) {
		return this.audioGenerationService.cancelGenerationJob(jobId, req.user.id);
	}

	@Post('jobs/:jobId/retry')
	async retryJob(
		@Param('jobId', ParseIntPipe) jobId: number,
		@Req() req: AuthenticatedRequest,
		@Body() dto: CreditMaximumDto
	) {
		const job = await this.audioGenerationService.retryFailedJob(jobId, req.user.id, dto?.maxCredits);

		this.audioGenerationService.startGenerationInBackground(job.id);

		return job;
	}

	@Get('audio/:audioId/stream')
	async streamAudio(
		@Param('audioId', ParseIntPipe) audioId: number,
		@Req() req: AuthenticatedRequest,
		@Res({ passthrough: true }) res: Response,
		@Headers('range') range?: string
	) {
		const audio = await this.audioGenerationService.getAudioFile(audioId, req.user.id);

		const metadata = await this.storageService.getMetadata(audio.filePath);
		const fileSize = metadata.size;

		res.setHeader('Content-Type', audio.mimeType);
		res.setHeader('Accept-Ranges', 'bytes');
		res.setHeader('Cache-Control', 'private, no-store');

		if (!range) {
			const fullFile = await this.storageService.getFile(audio.filePath);

			res.setHeader('Content-Length', fileSize);

			return new StreamableFile(fullFile.stream);
		}

		const match = /^bytes=(\d*)-(\d*)$/.exec(range);

		if (!match || (!match[1] && !match[2])) {
			throw new BadRequestException('Invalid range');
		}

		let start: number;
		let end: number;

		if (!match[1]) {
			const suffix = Number(match[2]);
			start = Math.max(0, fileSize - suffix);
			end = fileSize - 1;
		} else {
			start = Number(match[1]);
			end = match[2] ? Number(match[2]) : fileSize - 1;
		}

		if (
			!Number.isSafeInteger(start) ||
			!Number.isSafeInteger(end) ||
			start < 0 ||
			start >= fileSize ||
			end < start
		) {
			res.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
			res.setHeader('Content-Range', `bytes */${fileSize}`);
			return;
		}

		end = Math.min(end, fileSize - 1);

		const rangedFile = await this.storageService.getFile(audio.filePath, {
			start,
			end
		});

		res.status(HttpStatus.PARTIAL_CONTENT);
		res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
		res.setHeader('Content-Length', end - start + 1);

		return new StreamableFile(rangedFile.stream);
	}

	@Get('exports/:assetId/download')
	async downloadExportedWav(
		@Param('assetId', ParseIntPipe) assetId: number,
		@Req() req: AuthenticatedRequest,
		@Res({ passthrough: true }) res: Response
	): Promise<StreamableFile> {
		// Verify ownership and retrieve file metadata
		const file = await this.audioGenerationService.getExportedAudioFile(assetId, req.user.id);

		// Read exported WAV from its saved storage provider.
		const storedFile = await this.storageService.getFile(file.filePath);

		res.setHeader('Content-Type', file.mimeType);
		res.setHeader('Content-Length', storedFile.size);
		res.setHeader('Content-Disposition', attachment(file.filename));
		res.setHeader('Cache-Control', 'private, no-store');

		return new StreamableFile(storedFile.stream);
	}

	@Get('stories/:storyId/audio-history')
	getStoryAudioHistory(@Param('storyId', ParseIntPipe) storyId: number, @Req() req: AuthenticatedRequest) {
		return this.audioGenerationService.getStoryAudioHistory(storyId, req.user.id);
	}

	@Post('stories/:storyId/export-wav')
	async exportStoryWav(@Param('storyId', ParseIntPipe) storyId: number, @Req() req: AuthenticatedRequest) {
		return this.audioGenerationService.exportStoryWav(storyId, req.user.id);
	}

	@Get('stories/:storyId/download-zip')
	async downloadStoryAudioZip(
		@Param('storyId', ParseIntPipe) storyId: number,
		@Req() req: AuthenticatedRequest,
		@Res({ passthrough: true }) res: Response
	): Promise<StreamableFile> {
		const { stream, filename } = await this.audioGenerationService.downloadStoryAudioZip(storyId, req.user.id);

		res.setHeader('Content-Type', 'application/zip');
		res.setHeader('Content-Disposition', attachment(filename));
		res.setHeader('Cache-Control', 'private, no-store');

		return new StreamableFile(stream);
	}

	@Post('stories/:storyId/scenes/:sceneId/regenerate')
	async regenerateScene(
		@Param('storyId', ParseIntPipe) storyId: number,
		@Param('sceneId', ParseIntPipe) sceneId: number,
		@Req() req: AuthenticatedRequest,
		@Body() dto: CreditMaximumDto
	) {
		const job = await this.audioGenerationService.createSingleSceneJob(
			storyId,
			sceneId,
			req.user.id,
			dto?.maxCredits
		);

		this.audioGenerationService.startGenerationInBackground(job.id);

		return job;
	}
}
