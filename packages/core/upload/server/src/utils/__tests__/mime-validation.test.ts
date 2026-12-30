import { open } from 'node:fs/promises';
import { fileTypeFromBuffer } from 'file-type';
import {
  detectMimeType,
  isMimeTypeAllowed,
  validateFile,
  validateFiles,
  enforceUploadSecurity,
  type SecurityConfig,
} from '../mime-validation';

jest.mock('node:fs/promises');

jest.mock('file-type', () => ({
  fileTypeFromBuffer: jest.fn(),
}));

const mockOpen = jest.mocked(open);
const mockFileTypeFromBuffer = jest.mocked(fileTypeFromBuffer);

const mockFileRead = (content: Buffer | string) => {
  const source = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const fileHandle = {
    read: jest.fn(async (buffer: Buffer, offset: number, length: number) => {
      const bytesRead = source.copy(buffer, offset, 0, Math.min(source.length, length));

      return { bytesRead, buffer };
    }),
    close: jest.fn().mockResolvedValue(undefined),
  };

  mockOpen.mockResolvedValue(fileHandle as any);

  return fileHandle;
};

const mockStrapi = {
  log: {
    warn: jest.fn(),
    error: jest.fn(),
  },
  config: {
    get: jest.fn(),
  },
} as any;

describe('mime-validation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe('detectMimeType', () => {
    it('should throw error when file reading fails', async () => {
      mockOpen.mockRejectedValue(new Error('File not found'));

      await expect(detectMimeType({ path: '/nonexistent/file.jpg' })).rejects.toThrow(
        'Failed to read file: File not found'
      );
    });

    it('should return undefined when MIME type detection returns no result', async () => {
      const mockBuffer = Buffer.from('unknown data');
      mockFileRead(mockBuffer);
      mockFileTypeFromBuffer.mockResolvedValue(undefined);

      const result = await detectMimeType({ path: '/path/to/unknown.file' });

      expect(result).toBeUndefined();
    });

    it('should only read the first bytes needed for MIME detection', async () => {
      const fileHandle = mockFileRead(Buffer.alloc(10_000, 'a'));
      mockFileTypeFromBuffer.mockResolvedValue({ mime: 'image/jpeg', ext: 'jpg' });

      const result = await detectMimeType({ path: '/path/to/large-video.mp4' });

      expect(result).toBe('image/jpeg');
      expect(mockOpen).toHaveBeenCalledWith('/path/to/large-video.mp4', 'r');
      expect(fileHandle.read).toHaveBeenCalledWith(expect.any(Buffer), 0, 4100, 0);
      expect(fileHandle.close).toHaveBeenCalledTimes(1);
      expect(mockFileTypeFromBuffer.mock.calls[0][0]).toHaveLength(4100);
    });

    it('should throw error when MIME type detection fails', async () => {
      const mockBuffer = Buffer.from('corrupted data');
      const fileHandle = mockFileRead(mockBuffer);
      mockFileTypeFromBuffer.mockRejectedValue(new Error('Invalid file format'));

      await expect(detectMimeType({ path: '/path/to/corrupted.file' })).rejects.toThrow(
        'Failed to detect MIME type: Invalid file format'
      );
      expect(fileHandle.close).toHaveBeenCalledTimes(1);
    });
  });

  describe('isMimeTypeAllowed', () => {
    it('should return false for empty MIME type', () => {
      const config: SecurityConfig = { allowedTypes: ['image/*'] };

      expect(isMimeTypeAllowed('', config)).toBe(false);
      expect(isMimeTypeAllowed(null as any, config)).toBe(false);
      expect(isMimeTypeAllowed(undefined as any, config)).toBe(false);
    });

    it('should allow MIME type when no restrictions are configured', () => {
      const config: SecurityConfig = {};

      expect(isMimeTypeAllowed('image/jpeg', config)).toBe(true);
      expect(isMimeTypeAllowed('application/pdf', config)).toBe(true);
    });

    it('should return false when allowedTypes is explicit empty array (nothing allowed)', () => {
      const config: SecurityConfig = { allowedTypes: [] };

      expect(isMimeTypeAllowed('image/jpeg', config)).toBe(false);
      expect(isMimeTypeAllowed('application/pdf', config)).toBe(false);
      expect(isMimeTypeAllowed('text/plain', config)).toBe(false);
    });

    it('should deny MIME type when in denied list', () => {
      const config: SecurityConfig = {
        deniedTypes: ['application/x-executable', 'text/x-shellscript'],
      };

      expect(isMimeTypeAllowed('application/x-executable', config)).toBe(false);
      expect(isMimeTypeAllowed('text/x-shellscript', config)).toBe(false);
      expect(isMimeTypeAllowed('image/jpeg', config)).toBe(true);
    });

    it('should allow only MIME types in allowed list', () => {
      const config: SecurityConfig = {
        allowedTypes: ['image/jpeg', 'image/png', 'application/pdf'],
      };

      expect(isMimeTypeAllowed('image/jpeg', config)).toBe(true);
      expect(isMimeTypeAllowed('image/png', config)).toBe(true);
      expect(isMimeTypeAllowed('application/pdf', config)).toBe(true);
      expect(isMimeTypeAllowed('text/plain', config)).toBe(false);
    });

    it('should handle exact type matching', () => {
      const config: SecurityConfig = {
        allowedTypes: ['image/gif', 'video/mp4'],
        deniedTypes: ['video/quicktime'],
      };

      expect(isMimeTypeAllowed('image/gif', config)).toBe(true);
      expect(isMimeTypeAllowed('video/mp4', config)).toBe(true);
      expect(isMimeTypeAllowed('video/quicktime', config)).toBe(false);
      expect(isMimeTypeAllowed('audio/mp3', config)).toBe(false);
    });

    it('should handle wildcard patterns correctly', () => {
      const config: SecurityConfig = {
        allowedTypes: ['image/*', 'video/*'],
        deniedTypes: ['video/quicktime'],
      };

      expect(isMimeTypeAllowed('image/gif', config)).toBe(true);
      expect(isMimeTypeAllowed('video/mp4', config)).toBe(true);
      expect(isMimeTypeAllowed('video/quicktime', config)).toBe(false);
      expect(isMimeTypeAllowed('audio/mp3', config)).toBe(false);
    });

    it('should deny list takes precedence over allow list', () => {
      const config: SecurityConfig = {
        allowedTypes: ['image/*'],
        deniedTypes: ['image/svg+xml'],
      };

      expect(isMimeTypeAllowed('image/jpeg', config)).toBe(true);
      expect(isMimeTypeAllowed('image/svg+xml', config)).toBe(false);
    });

    it('should handle case insensitive matching', () => {
      const config: SecurityConfig = {
        allowedTypes: ['image/jpeg', 'application/pdf'],
      };

      expect(isMimeTypeAllowed('image/jpeg', config)).toBe(true);
      expect(isMimeTypeAllowed('APPLICATION/pdf', config)).toBe(true);
    });

    it('should handle hybrid allowlist and denylist correctly', () => {
      const config: SecurityConfig = {
        allowedTypes: ['image/*', 'application/*'],
        deniedTypes: ['application/x-executable'],
      };

      // PDF should be allowed (matches application/* but not in denied list)
      expect(isMimeTypeAllowed('application/pdf', config)).toBe(true);

      // Images should be allowed (matches image/*)
      expect(isMimeTypeAllowed('image/jpeg', config)).toBe(true);

      // Executables should be denied (in denied list, despite matching application/*)
      expect(isMimeTypeAllowed('application/x-executable', config)).toBe(false);

      // Text files should be denied (not in allowed list)
      expect(isMimeTypeAllowed('text/plain', config)).toBe(false);
    });
  });

  describe('validateFile', () => {
    const mockFile = {
      name: 'test.jpg',
      path: '/tmp/test.jpg',
      size: 100000,
      type: 'image/jpeg',
    };

    beforeEach(() => {
      mockStrapi.config.get.mockReturnValue({});
    });

    it('should return valid when no security config is provided', async () => {
      const config: SecurityConfig = {};

      const result = await validateFile(mockFile, config, mockStrapi);

      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('when no config, runs detection and returns detectedMime so stored file uses detected type when declared is octet-stream', async () => {
      mockFileRead(Buffer.from('fake docx content'));
      mockFileTypeFromBuffer.mockResolvedValue({
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ext: 'docx',
      });

      const fileWithOctetStream = {
        name: 'document.docx',
        path: '/tmp/document.docx',
        size: 100000,
        mimetype: 'application/octet-stream',
      };
      const config: SecurityConfig = {};

      const result = await validateFile(fileWithOctetStream, config, mockStrapi);

      expect(result.isValid).toBe(true);
      expect(result.detectedMime).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      expect(mockOpen).toHaveBeenCalled();
      expect(mockFileTypeFromBuffer).toHaveBeenCalled();
    });

    it('when no config and detection returns nothing, uses extension so stored mime is not octet-stream', async () => {
      mockFileRead(Buffer.from('unknown binary'));
      mockFileTypeFromBuffer.mockResolvedValue(undefined);

      const fileWithOctetStream = {
        name: 'document.pdf',
        path: '/tmp/document.pdf',
        size: 100000,
        mimetype: 'application/octet-stream',
      };
      const config: SecurityConfig = {};

      const result = await validateFile(fileWithOctetStream, config, mockStrapi);

      expect(result.isValid).toBe(true);
      expect(result.detectedMime).toBe('application/pdf');
    });

    it('stores video/quicktime for a .mov declared as application/octet-stream when detection finds nothing (#23788)', async () => {
      mockFileRead(Buffer.from('unknown binary'));
      mockFileTypeFromBuffer.mockResolvedValue(undefined);

      const movFile = {
        name: 'sample_960x400_ocean_with_audio.mov',
        path: '/tmp/sample.mov',
        size: 100000,
        mimetype: 'application/octet-stream',
      };

      const result = await validateFile(movFile, {}, mockStrapi);

      expect(result.isValid).toBe(true);
      expect(result.detectedMime).toBe('video/quicktime');
    });

    it('allows a .mov declared as application/octet-stream when video/* is in the allow list (#23788)', async () => {
      mockFileRead(Buffer.from('unknown binary'));
      mockFileTypeFromBuffer.mockResolvedValue(undefined);

      const movFile = {
        name: 'clip.mov',
        path: '/tmp/clip.mov',
        size: 100000,
        mimetype: 'application/octet-stream',
      };

      const result = await validateFile(movFile, { allowedTypes: ['video/*'] }, mockStrapi);

      expect(result.isValid).toBe(true);
      expect(result.detectedMime).toBe('video/quicktime');
    });

    it('should validate MIME type successfully', async () => {
      mockFileRead(Buffer.from('fake image'));
      mockFileTypeFromBuffer.mockResolvedValue({ mime: 'image/jpeg', ext: 'jpg' });

      const config: SecurityConfig = {
        allowedTypes: ['image/jpeg'],
      };

      const result = await validateFile(mockFile, config, mockStrapi);

      expect(result.isValid).toBe(true);
    });

    it('should reject disallowed MIME type', async () => {
      mockFileRead(Buffer.from('fake image'));
      mockFileTypeFromBuffer.mockResolvedValue({ mime: 'image/jpeg', ext: 'jpg' });

      const config: SecurityConfig = {
        allowedTypes: ['application/pdf'],
      };

      const result = await validateFile(mockFile, config, mockStrapi);

      expect(result.isValid).toBe(false);
      expect(result.error?.code).toBe('MIME_TYPE_NOT_ALLOWED');
      expect(
        result.error?.message?.includes('image/jpeg') ||
          result.error?.details?.finalType === 'image/jpeg' ||
          result.error?.details?.reason?.includes('allow list')
      ).toBe(true);
    });

    it('should allow SVG when detection returns application/xml but extension is image/svg+xml and image/* is allowed', async () => {
      mockFileRead('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>');
      mockFileTypeFromBuffer.mockResolvedValue({ mime: 'application/xml', ext: 'xml' });

      const svgFile = {
        name: 'logo.svg',
        path: '/tmp/logo.svg',
        size: 1000,
        type: 'image/svg+xml',
      };
      const config: SecurityConfig = {
        allowedTypes: ['image/*'],
      };

      const result = await validateFile(svgFile, config, mockStrapi);

      expect(result.isValid).toBe(true);
      expect(result.detectedMime).toBe('image/svg+xml');
    });

    describe('.ogg file declared as audio/ogg by the browser', () => {
      const oggFile = {
        name: 'clip.ogg',
        path: '/tmp/clip.ogg',
        size: 1000,
        type: 'audio/ogg',
      };

      it('stores video/ogg when the content is Theora video and only video/ogg is allowed', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'video/ogg', ext: 'ogv' });

        const result = await validateFile(oggFile, { allowedTypes: ['video/ogg'] }, mockStrapi);

        expect(result.isValid).toBe(true);
        expect(result.detectedMime).toBe('video/ogg');
      });

      it('stores video/ogg when the content is Theora video and there is no allow list', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'video/ogg', ext: 'ogv' });

        const result = await validateFile(oggFile, {}, mockStrapi);

        expect(result.isValid).toBe(true);
        expect(result.detectedMime).toBe('video/ogg');
      });

      it('rejects Theora video when only audio is allowed', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'video/ogg', ext: 'ogv' });

        const result = await validateFile(oggFile, { allowedTypes: ['audio/*'] }, mockStrapi);

        expect(result.isValid).toBe(false);
        expect(result.error?.code).toBe('MIME_TYPE_NOT_ALLOWED');
      });

      it('rejects Theora video when video is denied', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'video/ogg', ext: 'ogv' });

        const result = await validateFile(oggFile, { deniedTypes: ['video/*'] }, mockStrapi);

        expect(result.isValid).toBe(false);
        expect(result.error?.code).toBe('MIME_TYPE_NOT_ALLOWED');
      });

      it('still stores audio/ogg when the content is Vorbis audio', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'audio/ogg', ext: 'ogg' });

        const result = await validateFile(oggFile, { allowedTypes: ['audio/*'] }, mockStrapi);

        expect(result.isValid).toBe(true);
        expect(result.detectedMime).toBe('audio/ogg');
      });

      // The extension's type is checked against the deny list before detection runs, so a
      // Theora .ogg cannot get past a denied audio/* by being video.
      it('rejects Theora video when audio is denied, because the .ogg extension maps to audio', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'video/ogg', ext: 'ogv' });

        const result = await validateFile(oggFile, { deniedTypes: ['audio/*'] }, mockStrapi);

        expect(result.isValid).toBe(false);
        expect(result.error?.code).toBe('MIME_TYPE_NOT_ALLOWED');
      });
    });

    describe('Ogg containers with other extensions or declared types', () => {
      it('stores video/ogg for a Theora .ogg the browser declares as video/ogg', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'video/ogg', ext: 'ogv' });

        const result = await validateFile(
          { name: 'clip.ogg', path: '/tmp/clip.ogg', size: 1000, type: 'video/ogg' },
          { allowedTypes: ['video/*'] },
          mockStrapi
        );

        expect(result.isValid).toBe(true);
        expect(result.detectedMime).toBe('video/ogg');
      });

      it('stores audio/ogg for a Vorbis-only .ogv, which the browser declares as video/ogg', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'audio/ogg', ext: 'ogg' });

        const result = await validateFile(
          { name: 'song.ogv', path: '/tmp/song.ogv', size: 1000, type: 'video/ogg' },
          { allowedTypes: ['audio/*'] },
          mockStrapi
        );

        expect(result.isValid).toBe(true);
        expect(result.detectedMime).toBe('audio/ogg');
      });

      it('stores video/ogg for a Theora .ogx, which maps to application/ogg', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'video/ogg', ext: 'ogv' });

        const result = await validateFile(
          { name: 'clip.ogx', path: '/tmp/clip.ogx', size: 1000, type: 'application/ogg' },
          {},
          mockStrapi
        );

        expect(result.isValid).toBe(true);
        expect(result.detectedMime).toBe('video/ogg');
      });

      it('keeps the extension type when detection finds a generic Ogg stream', async () => {
        mockFileRead(Buffer.from('OggS'));
        mockFileTypeFromBuffer.mockResolvedValue({ mime: 'application/ogg', ext: 'ogx' });

        const result = await validateFile(
          { name: 'clip.ogg', path: '/tmp/clip.ogg', size: 1000, type: 'audio/ogg' },
          {},
          mockStrapi
        );

        expect(result.isValid).toBe(true);
        expect(result.detectedMime).toBe('audio/ogg');
      });
    });

    it('should reject all files when allowedTypes is explicit empty array', async () => {
      mockFileRead(Buffer.from('fake image'));
      mockFileTypeFromBuffer.mockResolvedValue({ mime: 'image/jpeg', ext: 'jpg' });

      const config: SecurityConfig = { allowedTypes: [] };

      const result = await validateFile(mockFile, config, mockStrapi);

      expect(result.isValid).toBe(false);
      expect(result.error?.code).toBe('MIME_TYPE_NOT_ALLOWED');
      expect(
        result.error?.details?.reason?.includes('allow list') ||
          result.error?.message?.includes('not allowed')
      ).toBe(true);
    });

    it('should reject undetectable file when allowedTypes is explicit empty array', async () => {
      mockFileRead(Buffer.from('binary data'));
      mockFileTypeFromBuffer.mockResolvedValue(undefined);

      const fileWithOctetStream = {
        ...mockFile,
        name: 'unknown.bin',
        type: 'application/octet-stream',
      };
      const config: SecurityConfig = { allowedTypes: [] };

      const result = await validateFile(fileWithOctetStream, config, mockStrapi);

      expect(result.isValid).toBe(false);
      expect(result.error?.code).toBe('MIME_TYPE_NOT_ALLOWED');
    });

    it('should handle files without path', async () => {
      const fileWithoutPath = { ...mockFile, path: undefined };
      const config: SecurityConfig = {
        allowedTypes: ['image/jpeg'],
      };

      const result = await validateFile(fileWithoutPath, config, mockStrapi);

      expect(result.isValid).toBe(true);
      expect(mockOpen).not.toHaveBeenCalled();
    });

    it('should extract file info from various file object formats', async () => {
      const fileVariants = [
        { originalname: 'test.jpg', mimetype: 'image/jpeg', size: 100000 },
        { filename: 'test.jpg', mimeType: 'image/jpeg', length: 100000 },
        { originalFilename: 'test.jpg', mime: 'image/jpeg', size: 100000 },
      ];

      const config: SecurityConfig = {
        allowedTypes: ['image/jpeg'],
      };

      for (const file of fileVariants) {
        const result = await validateFile(file, config, mockStrapi);
        expect(result.isValid).toBe(true);
      }
    });
  });

  describe('validateFiles', () => {
    const mockFile1 = {
      name: 'test1.jpg',
      path: '/tmp/test1.jpg',
      size: 100000,
      type: 'image/jpeg',
    };

    const mockFile2 = {
      name: 'test2.pdf',
      path: '/tmp/test2.pdf',
      size: 200000,
      type: 'application/pdf',
    };

    beforeEach(() => {
      mockStrapi.config.get.mockReturnValue({
        allowedTypes: ['image/jpeg', 'application/pdf'],
      });
    });

    it('should handle single file', async () => {
      mockFileRead(Buffer.from('fake image'));
      mockFileTypeFromBuffer.mockResolvedValue({ mime: 'image/jpeg', ext: 'jpg' });

      const results = await validateFiles(mockFile1, mockStrapi);

      expect(results).toHaveLength(1);
      expect(results[0].isValid).toBe(true);
    });

    it('should handle array of files', async () => {
      mockFileRead(Buffer.from('fake data'));
      mockFileTypeFromBuffer
        .mockResolvedValueOnce({ mime: 'image/jpeg', ext: 'jpg' })
        .mockResolvedValueOnce({ mime: 'application/pdf', ext: 'pdf' });

      const results = await validateFiles([mockFile1, mockFile2], mockStrapi);

      expect(results).toHaveLength(2);
      expect(results[0].isValid).toBe(true);
      expect(results[1].isValid).toBe(true);
    });

    it('should return empty array for empty input', async () => {
      const results = await validateFiles([], mockStrapi);
      expect(results).toHaveLength(0);
    });

    it('should handle validation errors gracefully', async () => {
      mockOpen.mockRejectedValue(new Error('Unexpected error'));
      mockStrapi.config.get.mockReturnValue({
        allowedTypes: ['application/pdf'],
      });

      const brokenFile = { ...mockFile1, path: '/invalid/path' };
      const results = await validateFiles([brokenFile], mockStrapi);

      expect(results).toHaveLength(1);
      expect(results[0].isValid).toBe(false);
      expect(results[0].error?.code).toBe('MIME_TYPE_NOT_ALLOWED');
    });

    it('should warn when no security config is found', async () => {
      mockStrapi.config.get.mockReturnValue({});

      const results = await validateFiles([mockFile1], mockStrapi);

      expect(results).toHaveLength(1);
      expect(results[0].isValid).toBe(true);
      expect(mockStrapi.log.warn).toHaveBeenCalledWith(
        expect.stringContaining('No upload security configuration found')
      );
    });

    it('when no config, still runs detection and returns detectedMime so enforceUploadSecurity can set detectedMimeType for octet-stream', async () => {
      mockStrapi.config.get.mockReturnValue({});
      mockFileRead(Buffer.from('fake docx'));
      mockFileTypeFromBuffer.mockResolvedValue({
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ext: 'docx',
      });

      const fileWithOctetStream = {
        name: 'document.docx',
        path: '/tmp/document.docx',
        size: 100000,
        mimetype: 'application/octet-stream',
      };

      const results = await validateFiles([fileWithOctetStream], mockStrapi);

      expect(results).toHaveLength(1);
      expect(results[0].isValid).toBe(true);
      expect(results[0].detectedMime).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
    });

    it('throws error if allowedTypes is not an array', async () => {
      mockStrapi.config.get.mockReturnValue({ allowedTypes: 'not-an-array' });
      await expect(validateFiles(mockFile1, mockStrapi as any)).rejects.toThrow(
        'Invalid configuration: allowedTypes must be an array of strings.'
      );
    });

    it('throws error if allowedTypes contains non-string items', async () => {
      mockStrapi.config.get.mockReturnValue({ allowedTypes: ['image/png', 123] });
      await expect(validateFiles(mockFile1, mockStrapi as any)).rejects.toThrow(
        'Invalid configuration: allowedTypes must be an array of strings.'
      );
    });

    it('throws error if deniedTypes is not an array', async () => {
      mockStrapi.config.get.mockReturnValue({ deniedTypes: 'not-an-array' });
      await expect(validateFiles(mockFile1, mockStrapi as any)).rejects.toThrow(
        'Invalid configuration: deniedTypes must be an array of strings.'
      );
    });

    it('throws error if deniedTypes contains non-string items', async () => {
      mockStrapi.config.get.mockReturnValue({ deniedTypes: ['image/png', 123] });
      await expect(validateFiles(mockFile1, mockStrapi as any)).rejects.toThrow(
        'Invalid configuration: deniedTypes must be an array of strings.'
      );
    });

    it('does not throw if config is valid', async () => {
      mockStrapi.config.get.mockReturnValue({
        allowedTypes: ['image/png'],
        deniedTypes: ['image/gif'],
      });
      await expect(validateFiles([], mockStrapi as any)).resolves.toBeInstanceOf(Array);
    });
  });

  describe('enforceUploadSecurity', () => {
    const mockFile = {
      name: 'test.jpg',
      path: '/tmp/test.jpg',
      size: 100000,
      type: 'image/jpeg',
    };

    beforeEach(() => {
      mockStrapi.config.get.mockReturnValue({
        allowedTypes: ['image/jpeg'],
      });
      mockFileRead(Buffer.from('fake image'));
      mockFileTypeFromBuffer.mockResolvedValue({ mime: 'image/jpeg', ext: 'jpg' });
    });

    it('should return valid files when security check passes', async () => {
      const result = await enforceUploadSecurity([mockFile], mockStrapi);

      expect(result.validFiles).toHaveLength(1);
      expect(result.validFileNames).toEqual(['test.jpg']);
      expect(result.errors).toHaveLength(0);
    });

    it('should enrich valid files with detected MIME type', async () => {
      mockStrapi.config.get.mockReturnValue({
        allowedTypes: ['application/*'],
      });
      mockFileRead(Buffer.from('fake docx'));
      mockFileTypeFromBuffer.mockResolvedValue({
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ext: 'docx',
      });

      const fileWithGenericMime = {
        name: 'test.docx',
        path: '/tmp/test.docx',
        size: 100000,
        type: 'application/octet-stream', // Generic MIME from client
      };

      const result = await enforceUploadSecurity([fileWithGenericMime], mockStrapi);

      expect(result.validFiles).toHaveLength(1);
      expect(result.validFiles[0].detectedMimeType).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      expect(result.errors).toHaveLength(0);
    });

    it('when no config, enriches file with detectedMimeType when declared is application/octet-stream so stored mime is detected type', async () => {
      mockStrapi.config.get.mockReturnValue({});
      mockFileRead(Buffer.from('fake docx'));
      mockFileTypeFromBuffer.mockResolvedValue({
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ext: 'docx',
      });

      const fileWithOctetStream = {
        name: 'document.docx',
        path: '/tmp/document.docx',
        size: 100000,
        mimetype: 'application/octet-stream',
      };

      const result = await enforceUploadSecurity([fileWithOctetStream], mockStrapi);

      expect(result.validFiles).toHaveLength(1);
      expect(result.validFiles[0].detectedMimeType).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      expect(result.errors).toHaveLength(0);
    });

    it('when no config and detection fails (undefined), uses extension so stored mime is not octet-stream', async () => {
      mockStrapi.config.get.mockReturnValue({});
      mockFileRead(Buffer.from('content'));
      mockFileTypeFromBuffer.mockResolvedValue(undefined);

      const fileWithExtOnly = {
        name: 'document.docx',
        path: '/tmp/document.docx',
        size: 100,
        mimetype: 'application/octet-stream',
      };

      const result = await enforceUploadSecurity([fileWithExtOnly], mockStrapi);

      expect(result.validFiles).toHaveLength(1);
      expect(result.validFiles[0].detectedMimeType).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      expect(result.errors).toHaveLength(0);
    });

    it('should return errors for disallowed MIME type', async () => {
      mockStrapi.config.get.mockReturnValue({
        allowedTypes: ['application/pdf'],
      });

      const result = await enforceUploadSecurity([mockFile], mockStrapi);

      expect(result.validFiles).toHaveLength(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].error.code).toBe('MIME_TYPE_NOT_ALLOWED');
    });

    it('should handle single file input', async () => {
      const result = await enforceUploadSecurity(mockFile, mockStrapi);

      expect(result.validFiles).toHaveLength(1);
      expect(result.validFileNames).toEqual(['test.jpg']);
      expect(result.errors).toHaveLength(0);
    });

    it('should include file index in error details', async () => {
      const files = [
        { ...mockFile, name: 'valid.jpg', type: 'image/jpeg' },
        { ...mockFile, name: 'invalid.exe', type: 'application/x-executable' },
      ];

      mockStrapi.config.get.mockReturnValue({
        allowedTypes: ['image/jpeg'],
      });

      mockFileTypeFromBuffer
        .mockResolvedValueOnce({ mime: 'image/jpeg', ext: 'jpg' })
        .mockResolvedValueOnce({ mime: 'application/x-tar', ext: 'tar' });

      const result = await enforceUploadSecurity(files, mockStrapi);

      expect(result.validFiles).toHaveLength(1);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].originalIndex).toBe(1);
      expect(result.errors[0].error.code).toBe('MIME_TYPE_NOT_ALLOWED');
    });
  });
});
