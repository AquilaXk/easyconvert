import { FormatCategory, FormatDefinition, ConversionFailedError, FileExtensionSpoofError } from './types';
import { LOTUS_RELEASE3_DEFINITIONS } from './registry-lotus';
import { SUBTITLE_DEFINITIONS } from './registry-subtitles';
import { CFBF_MAGIC, COMPOUND_FILE_ONLY_EXTENSIONS, GZIP_EXTENSIONS, ID3_MAGIC, id3v2Payload, isGzipFamilyCompatible, isMpegAudioSync, isPostScriptCompatible, lacksOwnSignature, ownSignatureVerdict, refusedWithoutSignature, sniffAacContainer, sniffFixedSignature, sniffFlacContainer, sniffZipPackage, startsWithBytes, signatureFormatOf } from './format-signatures';

export const FORMAT_REGISTRY: Record<string, FormatDefinition> = Object.assign(Object.create(null) as Record<string, FormatDefinition>, {
  // 1. AUDIO (24 formats)
  mp3: {
    id: 'mp3',
    name: 'MP3 Audio',
    extension: 'mp3',
    mimeType: 'audio/mpeg',
    category: 'audio',
    description: 'MPEG-1 Audio Layer III - Universal standard lossy compressed audio format.',
    targetFormats: ['mp3', 'wav', 'aac', 'ogg', 'flac', 'm4a', 'wma', 'opus', 'mp4', 'webm', 'zip', 'aiff'],
    optionsSchema: { audioBitrate: true, audioChannels: true, audioSampleRate: true, audioVolume: true },
  },
  wav: {
    id: 'wav',
    name: 'WAV Audio',
    extension: 'wav',
    mimeType: 'audio/wav',
    category: 'audio',
    description: 'Waveform Audio File Format - Uncompressed studio-grade PCM linear audio.',
    targetFormats: ['wav', 'mp3', 'aac', 'ogg', 'flac', 'm4a', 'wma', 'opus', 'mp4', 'webm', 'mkv', 'avi', 'zip', 'aiff'],
    optionsSchema: { audioBitrate: true, audioChannels: true, audioSampleRate: true, audioVolume: true },
  },
  aac: {
    id: 'aac',
    name: 'AAC Audio',
    extension: 'aac',
    mimeType: 'audio/aac',
    category: 'audio',
    description: 'Advanced Audio Coding - High-efficiency successor to MP3.',
    targetFormats: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'opus', 'zip', 'aac', 'aiff', 'wma'],
    optionsSchema: { audioBitrate: true, audioChannels: true, audioSampleRate: true },
  },
  flac: {
    id: 'flac',
    name: 'FLAC Audio',
    extension: 'flac',
    mimeType: 'audio/flac',
    category: 'audio',
    description: 'Free Lossless Audio Codec - Bit-perfect audio compression.',
    targetFormats: ['wav', 'mp3', 'aac', 'ogg', 'm4a', 'opus', 'zip', 'aiff', 'flac', 'wma'],
    optionsSchema: { audioChannels: true, audioSampleRate: true },
  },
  ogg: {
    id: 'ogg',
    name: 'OGG Vorbis',
    extension: 'ogg',
    mimeType: 'audio/ogg',
    category: 'audio',
    description: 'Open container format utilizing Vorbis or Opus compression.',
    targetFormats: ['mp3', 'wav', 'aac', 'flac', 'm4a', 'opus', 'zip', 'aiff', 'wma', 'ogg'],
    optionsSchema: { audioBitrate: true, audioChannels: true, audioSampleRate: true },
  },
  wma: {
    id: 'wma',
    name: 'WMA Audio',
    extension: 'wma',
    mimeType: 'audio/x-ms-wma',
    category: 'audio',
    description: 'Windows Media Audio proprietary audio data format.',
    targetFormats: ['mp3', 'wav', 'aac', 'flac', 'ogg', 'zip', 'aiff', 'm4a', 'wma'],
    optionsSchema: { audioBitrate: true, audioChannels: true },
  },
  m4a: {
    id: 'm4a',
    name: 'M4A Audio',
    extension: 'm4a',
    mimeType: 'audio/mp4',
    category: 'audio',
    description: 'MPEG-4 Audio container preferred across Apple devices and iTunes.',
    targetFormats: ['mp3', 'wav', 'aac', 'flac', 'ogg', 'opus', 'zip', 'aiff', 'm4a', 'wma'],
    optionsSchema: { audioBitrate: true, audioChannels: true, audioSampleRate: true },
  },
  opus: {
    id: 'opus',
    name: 'Opus Audio',
    extension: 'opus',
    mimeType: 'audio/opus',
    category: 'audio',
    description: 'IETF standard codec for interactive speech and music streaming.',
    targetFormats: ['mp3', 'wav', 'aac', 'ogg', 'flac', 'zip', 'aiff', 'm4a', 'opus', 'wma'],
    optionsSchema: { audioBitrate: true, audioChannels: true, audioSampleRate: true },
  },
  aiff: {
    id: 'aiff',
    name: 'AIFF Audio',
    extension: 'aiff',
    mimeType: 'audio/x-aiff',
    category: 'audio',
    description: 'Audio Interchange File Format developed by Apple for uncompressed PCM.',
    targetFormats: ['mp3', 'wav', 'flac', 'aac', 'm4a', 'zip', 'aiff', 'wma'],
    optionsSchema: { audioChannels: true, audioSampleRate: true },
  },
  aif: {
    id: 'aif',
    name: 'AIF Audio',
    extension: 'aif',
    mimeType: 'audio/x-aiff',
    category: 'audio',
    description: 'Alternative extension for Audio Interchange File Format.',
    targetFormats: ['mp3', 'wav', 'flac', 'aac', 'm4a', 'zip', 'aif', 'aiff', 'wma'],
    optionsSchema: { audioChannels: true, audioSampleRate: true },
  },
  alac: {
    id: 'alac',
    name: 'ALAC Audio',
    extension: 'alac',
    mimeType: 'audio/alac',
    category: 'audio',
    description: 'Apple Lossless Audio Codec for lossless audio storage.',
    targetFormats: ['flac', 'wav', 'mp3', 'm4a', 'aac', 'zip'],
    optionsSchema: { audioChannels: true, audioSampleRate: true },
  },
  amr: {
    id: 'amr',
    name: 'AMR Audio',
    extension: 'amr',
    mimeType: 'audio/amr',
    category: 'audio',
    description: 'Adaptive Multi-Rate audio codec optimized for mobile voice recordings.',
    targetFormats: ['mp3', 'wav', 'aac', 'ogg', 'zip', 'aiff', 'amr', 'flac', 'm4a', 'wma'],
    optionsSchema: { audioBitrate: true },
  },
  au: {
    id: 'au',
    name: 'Sun AU Audio',
    extension: 'au',
    mimeType: 'audio/basic',
    category: 'audio',
    description: 'Sun Microsystems / NeXT audio file format.',
    targetFormats: ['wav', 'mp3', 'ogg', 'flac', 'zip', 'aac', 'aiff', 'au', 'm4a', 'wma'],
    optionsSchema: { audioSampleRate: true },
  },
  caf: {
    id: 'caf',
    name: 'Core Audio CAF',
    extension: 'caf',
    mimeType: 'audio/x-caf',
    category: 'audio',
    description: 'Apple Core Audio Format handling multichannel audio and large sizes.',
    targetFormats: ['wav', 'mp3', 'm4a', 'flac', 'zip', 'aac', 'aiff', 'caf', 'wma'],
  },
  dts: {
    id: 'dts',
    name: 'DTS Audio',
    extension: 'dts',
    mimeType: 'audio/vnd.dts',
    category: 'audio',
    description: 'Digital Theater Systems multichannel surround sound audio.',
    targetFormats: ['wav', 'mp3', 'flac', 'ac3', 'zip'],
  },
  ac3: {
    id: 'ac3',
    name: 'Dolby AC3',
    extension: 'ac3',
    mimeType: 'audio/ac3',
    category: 'audio',
    description: 'Dolby Digital Audio Coding 3 surround sound standard.',
    targetFormats: ['mp3', 'wav', 'aac', 'flac', 'zip', 'ac3', 'aiff', 'm4a', 'wma'],
    optionsSchema: { audioBitrate: true, audioChannels: true },
  },
  mka: {
    id: 'mka',
    name: 'Matroska Audio',
    extension: 'mka',
    mimeType: 'audio/x-matroska',
    category: 'audio',
    description: 'Matroska open standard multimedia audio container.',
    targetFormats: ['mp3', 'wav', 'aac', 'flac', 'ogg', 'zip'],
  },
  ra: {
    id: 'ra',
    name: 'RealAudio',
    extension: 'ra',
    mimeType: 'audio/x-realaudio',
    category: 'audio',
    description: 'RealNetworks RealAudio streaming format.',
    targetFormats: ['mp3', 'wav', 'aac', 'zip'],
  },
  voc: {
    id: 'voc',
    name: 'Creative VOC',
    extension: 'voc',
    mimeType: 'audio/x-voc',
    category: 'audio',
    description: 'Creative Sound Blaster VOC audio format.',
    targetFormats: ['wav', 'mp3', 'ogg', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'voc', 'wma'],
  },
  mid: {
    id: 'mid',
    name: 'MIDI Music',
    extension: 'mid',
    mimeType: 'audio/midi',
    category: 'audio',
    description: 'Musical Instrument Digital Interface musical notation track.',
    targetFormats: ['wav', 'mp3', 'zip'],
  },
  midi: {
    id: 'midi',
    name: 'MIDI Stream',
    extension: 'midi',
    mimeType: 'audio/midi',
    category: 'audio',
    description: 'Standard MIDI file synthesizer sequencing data.',
    targetFormats: ['wav', 'mp3', 'zip'],
  },
  ape: {
    id: 'ape',
    name: "Monkey's Audio",
    extension: 'ape',
    mimeType: 'audio/ape',
    category: 'audio',
    description: "Monkey's Audio fast lossless audio compression.",
    targetFormats: ['flac', 'wav', 'mp3', 'zip'],
  },
  mpc: {
    id: 'mpc',
    name: 'Musepack',
    extension: 'mpc',
    mimeType: 'audio/x-musepack',
    category: 'audio',
    description: 'Musepack high-quality subband audio codec.',
    targetFormats: ['mp3', 'wav', 'flac', 'zip'],
  },
  spx: {
    id: 'spx',
    name: 'Speex Speech',
    extension: 'spx',
    mimeType: 'audio/ogg',
    category: 'audio',
    description: 'Speex patent-free voice codec designed for speech telecommunication.',
    targetFormats: ['wav', 'mp3', 'ogg', 'zip'],
  },

  // 2. VIDEO (30 formats)
  mp4: {
    id: 'mp4',
    name: 'MP4 Video',
    extension: 'mp4',
    mimeType: 'video/mp4',
    category: 'video',
    description: 'MPEG-4 Part 14 - Universal standard digital video container.',
    targetFormats: ['webm', 'mkv', 'avi', 'mov', 'mp3', 'wav', 'gif', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wma', 'webp', 'flv', 'mp4', 'wmv'],
    optionsSchema: { videoResolution: true, videoCodec: true, videoFps: true, audioBitrate: true },
  },
  webm: {
    id: 'webm',
    name: 'WebM Video',
    extension: 'webm',
    mimeType: 'video/webm',
    category: 'video',
    description: 'Royalty-free HTML5 video container format using VP8, VP9, or AV1.',
    targetFormats: ['mp4', 'mkv', 'avi', 'mov', 'mp3', 'wav', 'gif', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wma', 'webp', 'flv', 'webm', 'wmv'],
    optionsSchema: { videoResolution: true, videoCodec: true, videoFps: true },
  },
  mkv: {
    id: 'mkv',
    name: 'MKV Video',
    extension: 'mkv',
    mimeType: 'video/x-matroska',
    category: 'video',
    description: 'Matroska multimedia container holding multiple video, audio, and subtitle streams.',
    targetFormats: ['mp4', 'webm', 'avi', 'mov', 'mp3', 'wav', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wma', 'gif', 'webp', 'flv', 'mkv', 'wmv'],
    optionsSchema: { videoResolution: true, videoCodec: true, videoFps: true },
  },
  avi: {
    id: 'avi',
    name: 'AVI Video',
    extension: 'avi',
    mimeType: 'video/x-msvideo',
    category: 'video',
    description: 'Audio Video Interleave container developed by Microsoft.',
    targetFormats: ['mp4', 'webm', 'mkv', 'mov', 'mp3', 'wav', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wma', 'gif', 'webp', 'avi', 'flv', 'wmv'],
    optionsSchema: { videoResolution: true, videoCodec: true },
  },
  mov: {
    id: 'mov',
    name: 'QuickTime MOV',
    extension: 'mov',
    mimeType: 'video/quicktime',
    category: 'video',
    description: 'Apple QuickTime movie architecture container.',
    targetFormats: ['mp4', 'webm', 'mkv', 'avi', 'mp3', 'wav', 'gif', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wma', 'webp', 'flv', 'mov', 'wmv'],
    optionsSchema: { videoResolution: true, videoCodec: true, videoFps: true },
  },
  wmv: {
    id: 'wmv',
    name: 'Windows Media Video',
    extension: 'wmv',
    mimeType: 'video/x-ms-wmv',
    category: 'video',
    description: 'Microsoft Windows Media Video format.',
    targetFormats: ['mp4', 'webm', 'mkv', 'avi', 'mp3', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wav', 'wma', 'gif', 'webp', 'flv', 'mov', 'wmv'],
  },
  flv: {
    id: 'flv',
    name: 'Flash Video',
    extension: 'flv',
    mimeType: 'video/x-flv',
    category: 'video',
    description: 'Adobe Flash Video streaming format.',
    targetFormats: ['mp4', 'webm', 'mkv', 'mp3', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mov', 'wmv'],
  },
  '3gp': {
    id: '3gp',
    name: '3GPP Multimedia',
    extension: '3gp',
    mimeType: 'video/3gpp',
    category: 'video',
    description: '3rd Generation Partnership Project video container for mobile phones.',
    targetFormats: ['mp4', 'webm', 'mp3', 'wav', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wma', 'gif', 'webp', '3gp', 'avi', 'flv', 'mkv', 'mov', 'wmv'],
  },
  '3g2': {
    id: '3g2',
    name: '3GPP2 Video',
    extension: '3g2',
    mimeType: 'video/3gpp2',
    category: 'video',
    description: '3GPP2 container standard for mobile CDMA networks.',
    targetFormats: ['mp4', 'webm', 'mp3', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wav', 'wma', 'gif', 'webp', '3g2', 'avi', 'flv', 'mkv', 'mov', 'wmv'],
  },
  ts: {
    id: 'ts',
    name: 'MPEG Transport Stream',
    extension: 'ts',
    mimeType: 'video/mp2t',
    category: 'video',
    description: 'MPEG-2 Transport Stream for digital broadcast television.',
    targetFormats: ['mp4', 'mkv', 'webm', 'mp3', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mov', 'ts', 'wmv'],
  },
  mts: {
    id: 'mts',
    name: 'AVCHD MTS',
    extension: 'mts',
    mimeType: 'video/mp2t',
    category: 'video',
    description: 'Advanced Video Coding High Definition format used in camcorders.',
    targetFormats: ['mp4', 'mkv', 'mov', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mts', 'webm', 'wmv'],
  },
  m2ts: {
    id: 'm2ts',
    name: 'Blu-ray M2TS',
    extension: 'm2ts',
    mimeType: 'video/mp2t',
    category: 'video',
    description: 'BDAV MPEG-2 Transport Stream on Blu-ray discs.',
    targetFormats: ['mp4', 'mkv', 'mov', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'm2ts', 'webm', 'wmv'],
  },
  vob: {
    id: 'vob',
    name: 'DVD Video Object',
    extension: 'vob',
    mimeType: 'video/dvd',
    category: 'video',
    description: 'DVD Video Object container with MPEG-2 streams and AC3 audio.',
    targetFormats: ['mp4', 'mkv', 'avi', 'mp3', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'wav', 'wma', 'gif', 'webp', 'flv', 'mov', 'vob', 'webm', 'wmv'],
  },
  ogv: {
    id: 'ogv',
    name: 'Ogg Video',
    extension: 'ogv',
    mimeType: 'video/ogg',
    category: 'video',
    description: 'Ogg Video multiplexed container using Theora video compression.',
    targetFormats: ['mp4', 'webm', 'mkv', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mov', 'ogv', 'wmv'],
  },
  m4v: {
    id: 'm4v',
    name: 'iTunes M4V',
    extension: 'm4v',
    mimeType: 'video/x-m4v',
    category: 'video',
    description: 'Apple MPEG-4 video format file commonly used for iTunes video.',
    targetFormats: ['mp4', 'webm', 'mkv', 'mov', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'm4v', 'wmv'],
  },
  f4v: {
    id: 'f4v',
    name: 'Flash MP4 Video',
    extension: 'f4v',
    mimeType: 'video/x-f4v',
    category: 'video',
    description: 'Adobe Flash MP4-based video format.',
    targetFormats: ['mp4', 'webm', 'mkv', 'zip'],
  },
  asf: {
    id: 'asf',
    name: 'Advanced Systems Format',
    extension: 'asf',
    mimeType: 'video/x-ms-asf',
    category: 'video',
    description: 'Microsoft Advanced Systems Format for digital audio and video streaming.',
    targetFormats: ['mp4', 'webm', 'avi', 'zip'],
  },
  rm: {
    id: 'rm',
    name: 'RealMedia',
    extension: 'rm',
    mimeType: 'application/vnd.rn-realmedia',
    category: 'video',
    description: 'RealNetworks RealMedia legacy streaming media format.',
    targetFormats: ['mp4', 'webm', 'avi', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'flv', 'mkv', 'mov', 'rm', 'wmv'],
  },
  rmvb: {
    id: 'rmvb',
    name: 'RealMedia VBR',
    extension: 'rmvb',
    mimeType: 'application/vnd.rn-realmedia-vbr',
    category: 'video',
    description: 'RealMedia Variable Bitrate digital video.',
    targetFormats: ['mp4', 'webm', 'mkv', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mov', 'rmvb', 'wmv'],
  },
  divx: {
    id: 'divx',
    name: 'DivX Video',
    extension: 'divx',
    mimeType: 'video/divx',
    category: 'video',
    description: 'MPEG-4 Part 2 based high-compression video codec.',
    targetFormats: ['mp4', 'mkv', 'avi', 'zip'],
  },
  xvid: {
    id: 'xvid',
    name: 'Xvid Video',
    extension: 'xvid',
    mimeType: 'video/x-xvid',
    category: 'video',
    description: 'Open source MPEG-4 video codec container.',
    targetFormats: ['mp4', 'mkv', 'avi', 'zip'],
  },
  mpg: {
    id: 'mpg',
    name: 'MPEG Video',
    extension: 'mpg',
    mimeType: 'video/mpeg',
    category: 'video',
    description: 'Moving Picture Experts Group standardized MPEG video stream.',
    targetFormats: ['mp4', 'webm', 'mkv', 'avi', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'flv', 'mov', 'mpg', 'wmv'],
  },
  mpeg: {
    id: 'mpeg',
    name: 'MPEG-1/MPEG-2',
    extension: 'mpeg',
    mimeType: 'video/mpeg',
    category: 'video',
    description: 'MPEG digital video broadcast format.',
    targetFormats: ['mp4', 'webm', 'mkv', 'avi', 'zip', 'aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'flv', 'mov', 'mpeg', 'wmv'],
  },
  m2v: {
    id: 'm2v',
    name: 'MPEG-2 Video',
    extension: 'm2v',
    mimeType: 'video/x-mpeg2',
    category: 'video',
    description: 'Elementary video stream containing MPEG-2 video.',
    targetFormats: ['mp4', 'mkv', 'zip'],
  },
  h264: {
    id: 'h264',
    name: 'H.264 Raw Stream',
    extension: 'h264',
    mimeType: 'video/h264',
    category: 'video',
    description: 'Raw Advanced Video Coding (AVC) bitstream.',
    targetFormats: ['mp4', 'mkv', 'webm', 'zip'],
  },
  h265: {
    id: 'h265',
    name: 'H.265 / HEVC Stream',
    extension: 'h265',
    mimeType: 'video/h265',
    category: 'video',
    description: 'High Efficiency Video Coding raw bitstream.',
    targetFormats: ['mp4', 'mkv', 'webm', 'zip'],
  },
  hevc: {
    id: 'hevc',
    name: 'HEVC Video',
    extension: 'hevc',
    mimeType: 'video/hevc',
    category: 'video',
    description: 'HEVC next-generation compression standard.',
    targetFormats: ['mp4', 'mkv', 'webm', 'zip'],
  },
  av1: {
    id: 'av1',
    name: 'AOMedia Video 1',
    extension: 'av1',
    mimeType: 'video/av1',
    category: 'video',
    description: 'Open, royalty-free video coding format for web video.',
    targetFormats: ['mp4', 'webm', 'mkv', 'zip'],
  },
  webpvideo: {
    id: 'webpvideo',
    name: 'Animated WebP',
    extension: 'webp',
    mimeType: 'image/webp',
    category: 'video',
    description: 'Animated WebP graphic and motion sequence.',
    targetFormats: ['gif', 'mp4', 'png', 'zip'],
  },

  // 3. DOCUMENT & OFFICE (35 formats)
  pdf: {
    id: 'pdf',
    name: 'PDF Document',
    extension: 'pdf',
    mimeType: 'application/pdf',
    category: 'document',
    description: 'Portable Document Format - Industry standard fixed-layout document.',
    targetFormats: ['docx', 'html', 'md', 'pdf', 'rtf', 'txt', 'epub', 'xlsx', 'png', 'pptx', 'svg', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb', 'jpg', 'tiff', 'xls', 'hocr', 'alto', 'avif', 'bmp', 'gif', 'ico', 'psd', 'webp', 'eps', 'ps', 'dxf', 'odd', 'doc', 'ppt', 'emf', 'wmf'],
    optionsSchema: { orientation: true, layout: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  docx: {
    id: 'docx',
    name: 'Microsoft Word (DOCX)',
    extension: 'docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    category: 'document',
    description: 'Microsoft Word OpenXML document format with complete styles and tables.',
    targetFormats: ['pdf', 'html', 'txt', 'md', 'epub', 'odt', 'pptx', 'zip', 'doc', 'rtf', 'jpg', 'png', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb'],
    optionsSchema: { orientation: true, imageDpi: true, jpegQuality: true },
  },
  doc: {
    id: 'doc',
    name: 'Microsoft Word 97-2003',
    extension: 'doc',
    mimeType: 'application/msword',
    category: 'document',
    description: 'Legacy binary Microsoft Word document format.',
    targetFormats: ['docx', 'pdf', 'txt', 'html', 'md', 'zip', 'odt', 'rtf', 'jpg', 'png', 'xps'],
  },
  docm: {
    id: 'docm',
    name: 'Word Macro-Enabled DOCM',
    extension: 'docm',
    mimeType: 'application/vnd.ms-word.document.macroEnabled.12',
    category: 'document',
    description: 'Microsoft Word macro-enabled OpenXML document.',
    targetFormats: ['pdf', 'html', 'txt', 'zip', 'md', 'xps', 'doc', 'docx', 'jpg', 'odt', 'png', 'rtf'],
  },
  dotx: {
    id: 'dotx',
    name: 'Word Template DOTX',
    extension: 'dotx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
    category: 'document',
    description: 'Word template file for pre-formatted document structures.',
    targetFormats: ['docx', 'pdf', 'html', 'txt', 'zip', 'odt', 'xps', 'doc', 'jpg', 'png', 'rtf'],
  },
  dot: {
    id: 'dot',
    name: 'Word Template DOT',
    extension: 'dot',
    mimeType: 'application/msword',
    category: 'document',
    description: 'Legacy Word template file.',
    targetFormats: ['docx', 'pdf', 'txt', 'zip', 'html', 'odt', 'xps', 'doc', 'jpg', 'png', 'rtf'],
  },
  rtf: {
    id: 'rtf',
    name: 'Rich Text Format',
    extension: 'rtf',
    mimeType: 'application/rtf',
    category: 'document',
    description: 'Cross-platform document format with text formatting and font tables.',
    targetFormats: ['docx', 'pdf', 'html', 'txt', 'md', 'zip', 'doc', 'odt', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb', 'jpg', 'png', 'xps', 'hwp', 'hwpx'],
  },
  odt: {
    id: 'odt',
    name: 'OpenDocument Text',
    extension: 'odt',
    mimeType: 'application/vnd.oasis.opendocument.text',
    category: 'document',
    description: 'OASIS OpenDocument Text standard used in LibreOffice and OpenOffice.',
    targetFormats: ['docx', 'pdf', 'html', 'txt', 'md', 'epub', 'zip', 'doc', 'rtf', 'jpg', 'png', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb'],
  },
  ott: {
    id: 'ott',
    name: 'OpenDocument Template',
    extension: 'ott',
    mimeType: 'application/vnd.oasis.opendocument.text-template',
    category: 'document',
    description: 'OpenDocument Text Template for creating structured office documents.',
    targetFormats: ['odt', 'docx', 'pdf', 'txt', 'zip'],
  },
  fodt: {
    id: 'fodt',
    name: 'Flat XML ODF Text',
    extension: 'fodt',
    mimeType: 'application/vnd.oasis.opendocument.text-flat-xml',
    category: 'document',
    description: 'OpenDocument text stored as a single flat XML file.',
    targetFormats: ['odt', 'docx', 'pdf', 'html', 'zip'],
  },
  txt: {
    id: 'txt',
    name: 'Plain Text (TXT)',
    extension: 'txt',
    mimeType: 'text/plain',
    category: 'document',
    description: 'Standard unformatted plain text document.',
    targetFormats: ['pdf', 'docx', 'html', 'md', 'epub', 'pptx', 'zip', 'odt', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb', 'xps', 'hwp', 'hwpx', 'doc', 'jpg', 'png', 'rtf', 'tex'],
    optionsSchema: { orientation: true },
  },
  text: {
    id: 'text',
    name: 'Text Document',
    extension: 'text',
    mimeType: 'text/plain',
    category: 'document',
    description: 'Generic text file standard.',
    targetFormats: ['pdf', 'docx', 'html', 'md', 'pptx', 'zip', 'hwp', 'hwpx'],
  },
  md: {
    id: 'md',
    name: 'Markdown (MD)',
    extension: 'md',
    mimeType: 'text/markdown',
    category: 'document',
    description: 'Lightweight markup language with plain-text formatting syntax.',
    targetFormats: ['html', 'pdf', 'docx', 'txt', 'epub', 'pptx', 'odp', 'odt', 'zip', 'md', 'hwp', 'hwpx', 'doc', 'jpg', 'png', 'rtf', 'rst', 'tex'],
    optionsSchema: { orientation: true },
  },
  html: {
    id: 'html',
    name: 'HTML Document',
    extension: 'html',
    mimeType: 'text/html',
    category: 'document',
    description: 'HyperText Markup Language - Standard document format for web pages.',
    targetFormats: ['pdf', 'docx', 'txt', 'md', 'epub', 'zip', 'odt', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb', 'hwp', 'hwpx', 'doc', 'jpg', 'png', 'rtf', 'tex'],
    optionsSchema: { orientation: true },
  },
  htm: {
    id: 'htm',
    name: 'HTM Webpage',
    extension: 'htm',
    mimeType: 'text/html',
    category: 'document',
    description: 'Short extension HyperText Markup Language file.',
    targetFormats: ['pdf', 'docx', 'txt', 'md', 'epub', 'zip', 'odt', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb', 'doc', 'jpg', 'png', 'rtf'],
  },
  xhtml: {
    id: 'xhtml',
    name: 'Extensible HTML',
    extension: 'xhtml',
    mimeType: 'application/xhtml+xml',
    category: 'document',
    description: 'XML-formulated strictly validated HTML document.',
    targetFormats: ['pdf', 'docx', 'html', 'txt', 'md', 'zip'],
  },
  pages: {
    id: 'pages',
    name: 'Apple Pages',
    extension: 'pages',
    mimeType: 'application/x-iwork-pages-sffpages',
    category: 'document',
    description: 'Apple iWork Pages word processing document.',
    targetFormats: ['zip', 'doc', 'docx', 'epub', 'jpg', 'pdf', 'png', 'txt'],
  },
  wpd: {
    id: 'wpd',
    name: 'WordPerfect Document',
    extension: 'wpd',
    mimeType: 'application/vnd.wordperfect',
    category: 'document',
    description: 'Corel WordPerfect legacy word processing document.',
    targetFormats: ['docx', 'pdf', 'txt', 'zip', 'html', 'md', 'odt', 'doc', 'rtf', 'jpg', 'png'],
  },
  wps: {
    id: 'wps',
    name: 'Microsoft Works WPS',
    extension: 'wps',
    mimeType: 'application/vnd.ms-works',
    category: 'document',
    description: 'Microsoft Works Word Processor document.',
    targetFormats: ['docx', 'pdf', 'txt', 'zip', 'html', 'md', 'odt', 'doc', 'rtf', 'jpg', 'png'],
  },
  rst: {
    id: 'rst',
    name: 'reStructuredText',
    extension: 'rst',
    mimeType: 'text/x-rst',
    category: 'document',
    description: 'Python Sphinx and Docutils structured text formatting markup.',
    targetFormats: ['html', 'md', 'pdf', 'docx', 'txt', 'zip', 'odt', 'rtf'],
  },
  tex: {
    id: 'tex',
    name: 'LaTeX Source',
    extension: 'tex',
    mimeType: 'application/x-tex',
    category: 'document',
    description: 'TeX/LaTeX typesetting source document for mathematics and academic papers.',
    targetFormats: ['pdf', 'html', 'txt', 'md', 'zip'],
  },
  latex: {
    id: 'latex',
    name: 'LaTeX Document',
    extension: 'latex',
    mimeType: 'application/x-latex',
    category: 'document',
    description: 'Full LaTeX publication macro package document.',
    targetFormats: ['pdf', 'html', 'txt', 'zip'],
  },
  djvu: {
    id: 'djvu',
    name: 'DjVu Scanned Document',
    extension: 'djvu',
    mimeType: 'image/vnd.djvu',
    category: 'document',
    description: 'High-density compression format designed for scanned books and high-res text.',
    targetFormats: ['pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'png', 'ps', 'psd', 'svg', 'tiff', 'webp'],
    optionsSchema: { pages: true, dpi: true },
  },
  abw: {
    id: 'abw',
    name: 'AbiWord Document',
    extension: 'abw',
    mimeType: 'application/x-abiword',
    category: 'document',
    description: 'AbiWord open-source word processor XML file.',
    targetFormats: ['docx', 'pdf', 'txt', 'html', 'zip', 'md', 'odt', 'doc', 'jpg', 'png', 'rtf'],
  },
  zabw: {
    id: 'zabw',
    name: 'Compressed AbiWord',
    extension: 'zabw',
    mimeType: 'application/x-abiword',
    category: 'document',
    description: 'GZ-compressed AbiWord document.',
    targetFormats: ['docx', 'pdf', 'txt', 'zip', 'html', 'md', 'odt', 'doc', 'jpg', 'png', 'rtf'],
  },
  sdw: {
    id: 'sdw',
    name: 'StarWriter Document',
    extension: 'sdw',
    mimeType: 'application/vnd.stardivision.writer',
    category: 'document',
    description: 'StarOffice StarWriter word processing document.',
    targetFormats: ['docx', 'pdf', 'txt', 'odt', 'zip'],
  },
  sxw: {
    id: 'sxw',
    name: 'OpenOffice 1.0 Text',
    extension: 'sxw',
    mimeType: 'application/vnd.sun.xml.writer',
    category: 'document',
    description: 'Legacy Sun OpenOffice 1.x text document.',
    targetFormats: ['odt', 'docx', 'pdf', 'txt', 'zip'],
  },
  pdb: {
    id: 'pdb',
    name: 'Palm OS Database Doc',
    extension: 'pdb',
    mimeType: 'application/vnd.palm',
    category: 'document',
    description: 'Palm OS document database file format.',
    targetFormats: ['txt', 'pdf', 'epub', 'zip', 'azw3', 'lrf', 'mobi', 'oeb', 'rtf'],
  },
  pdfa: {
    id: 'pdfa',
    name: 'PDF/A Archival',
    extension: 'pdfa',
    mimeType: 'application/pdf',
    category: 'document',
    description: 'ISO-standardized version of PDF specialized for long-term archiving.',
    targetFormats: ['pdf', 'docx', 'txt', 'html', 'zip'],
  },
  xps: {
    id: 'xps',
    name: 'XML Paper Specification',
    extension: 'xps',
    mimeType: 'application/vnd.ms-xpsdocument',
    category: 'document',
    description: 'Microsoft XML Paper Specification fixed document format.',
    targetFormats: ['pdf', 'txt', 'zip', 'html', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'png', 'ps', 'psd', 'svg', 'tiff', 'webp', 'odd'],
  },
  oxps: {
    id: 'oxps',
    name: 'OpenXPS Document',
    extension: 'oxps',
    mimeType: 'application/oxps',
    category: 'document',
    description: 'Open XML Paper Specification standardized by ECMA-388.',
    targetFormats: ['pdf', 'txt', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'png', 'ps', 'psd', 'svg', 'tiff', 'webp'],
  },
  eml: {
    id: 'eml',
    name: 'Email Message EML',
    extension: 'eml',
    mimeType: 'message/rfc822',
    category: 'document',
    description: 'Standard RFC-822 internet email message file with headers and body.',
    targetFormats: ['pdf', 'html', 'txt', 'docx', 'zip'],
  },
  msg: {
    id: 'msg',
    name: 'Outlook Message MSG',
    extension: 'msg',
    mimeType: 'application/vnd.ms-outlook',
    category: 'document',
    description: 'Microsoft Outlook binary compound file email message format.',
    targetFormats: ['pdf', 'html', 'txt', 'zip'],
  },
  log: {
    id: 'log',
    name: 'Log File',
    extension: 'log',
    mimeType: 'text/plain',
    category: 'document',
    description: 'Chronological system event record text file.',
    targetFormats: ['txt', 'pdf', 'html', 'zip'],
  },
  man: {
    id: 'man',
    name: 'Unix Manual Page',
    extension: 'man',
    mimeType: 'application/x-troff-man',
    category: 'document',
    description: 'Unix troff/groff manual page documentation format.',
    targetFormats: ['txt', 'html', 'pdf', 'zip'],
  },
  hocr: {
    id: 'hocr',
    name: 'hOCR HTML Document',
    extension: 'hocr',
    mimeType: 'application/xhtml+xml',
    category: 'document',
    description: 'hOCR 1.2 open standard XHTML OCR output with spatial bounding boxes and word confidence.',
    targetFormats: ['txt', 'html', 'pdf', 'alto', 'hocr'],
    optionsSchema: { ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  alto: {
    id: 'alto',
    name: 'ALTO XML Document',
    extension: 'xml',
    mimeType: 'application/xml',
    category: 'document',
    description: 'ALTO 4.x XML Library of Congress standard format for text layout and OCR geometry.',
    targetFormats: ['txt', 'html', 'pdf', 'hocr', 'alto'],
    optionsSchema: { ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },

  // 4. EBOOK (18 formats)
  epub: {
    id: 'epub',
    name: 'Electronic Publication (EPUB)',
    extension: 'epub',
    mimeType: 'application/epub+zip',
    category: 'ebook',
    description: 'Official standard reflowable digital book format by IDPF.',
    targetFormats: ['pdf', 'docx', 'txt', 'html', 'zip', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb', 'rtf'],
  },
  mobi: {
    id: 'mobi',
    name: 'Mobipocket Ebook',
    extension: 'mobi',
    mimeType: 'application/x-mobipocket-ebook',
    category: 'ebook',
    description: 'Amazon Kindle Mobipocket reflowable electronic book format.',
    targetFormats: ['epub', 'pdf', 'txt', 'azw3', 'zip', 'lrf', 'oeb', 'pdb', 'rtf'],
  },
  azw: {
    id: 'azw',
    name: 'Amazon Kindle AZW',
    extension: 'azw',
    mimeType: 'application/vnd.amazon.ebook',
    category: 'ebook',
    description: 'Amazon Kindle original proprietary ebook format.',
    targetFormats: ['epub', 'pdf', 'mobi', 'txt', 'zip', 'azw3', 'lrf', 'oeb', 'pdb', 'rtf'],
  },
  azw3: {
    id: 'azw3',
    name: 'Kindle Format 8 (AZW3)',
    extension: 'azw3',
    mimeType: 'application/vnd.amazon.mobi8-ebook',
    category: 'ebook',
    description: 'Kindle Format 8 supporting HTML5 and CSS3 styling.',
    targetFormats: ['epub', 'pdf', 'mobi', 'txt', 'zip', 'lrf', 'oeb', 'pdb', 'rtf'],
  },
  fb2: {
    id: 'fb2',
    name: 'FictionBook 2.0',
    extension: 'fb2',
    mimeType: 'application/x-fictionbook+xml',
    category: 'ebook',
    description: 'XML-based Russian open ebook format with structured semantic metadata.',
    targetFormats: ['epub', 'pdf', 'txt', 'docx', 'zip', 'html', 'md', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb', 'rtf'],
  },
  ibooks: {
    id: 'ibooks',
    name: 'Apple Books iBooks',
    extension: 'ibooks',
    mimeType: 'application/x-ibooks+zip',
    category: 'ebook',
    description: 'Apple Books proprietary multi-touch interactive digital book format.',
    targetFormats: ['zip'],
  },
  cbr: {
    id: 'cbr',
    name: 'Comic Book RAR (CBR)',
    extension: 'cbr',
    mimeType: 'application/vnd.comicbook-rar',
    category: 'ebook',
    description: 'Comic Book Archive packaged in RAR compression.',
    targetFormats: ['zip', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb', 'pdf', 'rtf', 'txt'],
  },
  cbz: {
    id: 'cbz',
    name: 'Comic Book ZIP (CBZ)',
    extension: 'cbz',
    mimeType: 'application/vnd.comicbook+zip',
    category: 'ebook',
    description: 'Comic Book Archive packaged in standard ZIP compression.',
    targetFormats: ['pdf', 'zip', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb', 'rtf', 'txt'],
  },
  cb7: {
    id: 'cb7',
    name: 'Comic Book 7z (CB7)',
    extension: 'cb7',
    mimeType: 'application/x-cbr',
    category: 'ebook',
    description: 'Comic Book Archive packaged in 7-Zip LZMA format.',
    targetFormats: ['pdf', 'zip'],
  },
  cbt: {
    id: 'cbt',
    name: 'Comic Book TAR (CBT)',
    extension: 'cbt',
    mimeType: 'application/x-cbr',
    category: 'ebook',
    description: 'Comic Book Archive packaged in TAR format.',
    targetFormats: ['pdf', 'zip'],
  },
  lit: {
    id: 'lit',
    name: 'Microsoft Reader LIT',
    extension: 'lit',
    mimeType: 'application/x-ms-reader',
    category: 'ebook',
    description: 'Microsoft Reader compressed ebook format.',
    targetFormats: ['zip', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb', 'pdf', 'rtf', 'txt'],
  },
  lrf: {
    id: 'lrf',
    name: 'Sony Reader LRF',
    extension: 'lrf',
    mimeType: 'application/x-sony-bbeb',
    category: 'ebook',
    description: 'Sony Broadband Electronic Book (BBeB) reader format.',
    targetFormats: ['epub', 'pdf', 'txt', 'zip', 'rtf', 'azw3', 'mobi', 'oeb', 'pdb'],
  },
  prc: {
    id: 'prc',
    name: 'Product Resource PRC',
    extension: 'prc',
    mimeType: 'application/x-mobipocket-ebook',
    category: 'ebook',
    description: 'PalmOS Mobipocket compiled electronic book package.',
    targetFormats: ['zip', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb', 'pdf', 'rtf', 'txt'],
  },
  rb: {
    id: 'rb',
    name: 'Rocket eBook',
    extension: 'rb',
    mimeType: 'application/x-rocketbook',
    category: 'ebook',
    description: 'NuvoMedia Rocket eBook historical electronic reader format.',
    targetFormats: ['epub', 'pdf', 'txt', 'html', 'zip', 'rtf', 'azw3', 'lrf', 'mobi', 'oeb', 'pdb'],
  },
  snb: {
    id: 'snb',
    name: 'Shanda Bambook SNB',
    extension: 'snb',
    mimeType: 'application/x-snb',
    category: 'ebook',
    description: 'Shanda Bambook electronic book archive format.',
    targetFormats: ['zip', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb', 'pdf', 'rtf', 'txt'],
  },
  tcr: {
    id: 'tcr',
    name: 'Psion TCR Ebook',
    extension: 'tcr',
    mimeType: 'application/x-tcr',
    category: 'ebook',
    description: 'Psion Series 3 palmtop computer compressed ebook format.',
    targetFormats: ['zip', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb', 'pdf', 'rtf', 'txt'],
  },
  chm: {
    id: 'chm',
    name: 'Compiled HTML Help',
    extension: 'chm',
    mimeType: 'application/vnd.ms-htmlhelp',
    category: 'ebook',
    description: 'Microsoft Compiled HTML Help documentation and online book file.',
    targetFormats: ['zip', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb', 'pdf', 'rtf', 'txt'],
  },
  djv: {
    id: 'djv',
    name: 'DjVu Book Image',
    extension: 'djv',
    mimeType: 'image/vnd.djvu',
    category: 'ebook',
    description: 'DjVu scanned document short extension.',
    targetFormats: ['pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'png', 'ps', 'psd', 'svg', 'tiff', 'webp'],
  },

  // 5. SPREADSHEET & DATA (26 formats)
  csv: {
    id: 'csv',
    name: 'CSV Tabular Data',
    extension: 'csv',
    mimeType: 'text/csv',
    category: 'data',
    description: 'Comma-Separated Values tabular structured spreadsheet format.',
    targetFormats: ['xlsx', 'json', 'tsv', 'parquet', 'html', 'yaml', 'pdf', 'ods', 'xls', 'zip', 'jpg', 'png'],
    optionsSchema: { delimiter: true, preserveTables: true },
  },
  tsv: {
    id: 'tsv',
    name: 'TSV Structured Data',
    extension: 'tsv',
    mimeType: 'text/tab-separated-values',
    category: 'data',
    description: 'Tab-Separated Values structured data exchange format.',
    targetFormats: ['csv', 'xlsx', 'json', 'parquet', 'html', 'yaml', 'pdf', 'ods', 'xls', 'zip'],
    optionsSchema: { delimiter: true, preserveTables: true },
  },
  json: {
    id: 'json',
    name: 'JSON Object Notation',
    extension: 'json',
    mimeType: 'application/json',
    category: 'data',
    description: 'JavaScript Object Notation universal lightweight data interchange format.',
    targetFormats: ['csv', 'tsv', 'parquet', 'yaml', 'xml', 'xlsx', 'txt', 'pdf', 'ods', 'xls', 'zip', 'toml'],
    optionsSchema: { delimiter: true },
  },
  yaml: {
    id: 'yaml',
    name: 'YAML Data Language',
    extension: 'yaml',
    mimeType: 'application/x-yaml',
    category: 'data',
    description: 'Human-friendly data serialization standard.',
    targetFormats: ['json', 'txt', 'zip', 'toml', 'xlsx', 'ods', 'xls'],
  },
  yml: {
    id: 'yml',
    name: 'YML Data Language',
    extension: 'yml',
    mimeType: 'application/x-yaml',
    category: 'data',
    description: 'YAML configuration and data format short extension.',
    targetFormats: ['json', 'txt', 'zip', 'toml', 'xlsx', 'ods', 'xls'],
  },
  xml: {
    id: 'xml',
    name: 'XML Structured Document',
    extension: 'xml',
    mimeType: 'application/xml',
    category: 'data',
    description: 'Extensible Markup Language hierarchical structured document.',
    targetFormats: ['json', 'yaml', 'txt', 'csv', 'zip', 'xlsx', 'ods', 'xls'],
  },
  toml: {
    id: 'toml',
    name: 'TOML Configuration',
    extension: 'toml',
    mimeType: 'application/toml',
    category: 'data',
    description: 'TOML v1.0.0 configuration format with typed tables, arrays and datetimes.',
    targetFormats: ['json', 'yaml', 'xml', 'txt', 'zip'],
  },
  xlsx: {
    id: 'xlsx',
    name: 'Microsoft Excel (XLSX)',
    extension: 'xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    category: 'spreadsheet',
    description: 'Microsoft Excel OpenXML spreadsheet with complete grid, formulas, and cells.',
    targetFormats: ['csv', 'tsv', 'json', 'pdf', 'html', 'ods', 'xls', 'xml', 'zip', 'jpg', 'png'],
  },
  xls: {
    id: 'xls',
    name: 'Excel 97-2003 (XLS)',
    extension: 'xls',
    mimeType: 'application/vnd.ms-excel',
    category: 'spreadsheet',
    description: 'Microsoft Excel 97-2003 legacy binary BIFF8 spreadsheet format.',
    targetFormats: ['xlsx', 'csv', 'tsv', 'json', 'pdf', 'html', 'ods', 'zip', 'jpg', 'png'],
  },
  xlsm: {
    id: 'xlsm',
    name: 'Excel Macro-Enabled XLSM',
    extension: 'xlsm',
    mimeType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    category: 'spreadsheet',
    description: 'Excel spreadsheet supporting embedded VBA macros.',
    targetFormats: ['xlsx', 'csv', 'pdf', 'zip', 'html', 'xps', 'ods', 'xls', 'jpg', 'png'],
  },
  xltx: {
    id: 'xltx',
    name: 'Excel Template XLTX',
    extension: 'xltx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.template',
    category: 'spreadsheet',
    description: 'Microsoft Excel OpenXML spreadsheet template.',
    targetFormats: ['xlsx', 'csv', 'pdf', 'zip'],
  },
  xlt: {
    id: 'xlt',
    name: 'Excel Template XLT',
    extension: 'xlt',
    mimeType: 'application/vnd.ms-excel',
    category: 'spreadsheet',
    description: 'Legacy Microsoft Excel binary spreadsheet template.',
    targetFormats: ['xlsx', 'csv', 'pdf', 'zip'],
  },
  ods: {
    id: 'ods',
    name: 'OpenDocument Spreadsheet (ODS)',
    extension: 'ods',
    mimeType: 'application/vnd.oasis.opendocument.spreadsheet',
    category: 'spreadsheet',
    description: 'OASIS OpenDocument Spreadsheet format used in LibreOffice Calc.',
    targetFormats: ['xlsx', 'csv', 'tsv', 'pdf', 'json', 'html', 'xls', 'zip', 'jpg', 'png'],
    optionsSchema: { preserveTables: true },
  },
  ots: {
    id: 'ots',
    name: 'OpenDocument Spreadsheet Template',
    extension: 'ots',
    mimeType: 'application/vnd.oasis.opendocument.spreadsheet-template',
    category: 'spreadsheet',
    description: 'OpenDocument Spreadsheet template file.',
    targetFormats: ['ods', 'xlsx', 'csv', 'pdf', 'zip'],
  },
  fods: {
    id: 'fods',
    name: 'Flat XML ODF Spreadsheet',
    extension: 'fods',
    mimeType: 'application/vnd.oasis.opendocument.spreadsheet-flat-xml',
    category: 'spreadsheet',
    description: 'Single uncompressed XML representation of OpenDocument Spreadsheet.',
    targetFormats: ['ods', 'xlsx', 'csv', 'zip'],
  },
  numbers: {
    id: 'numbers',
    name: 'Apple Numbers',
    extension: 'numbers',
    mimeType: 'application/x-iwork-numbers-sffnumbers',
    category: 'spreadsheet',
    description: 'Apple iWork Numbers spreadsheet application file.',
    targetFormats: ['xlsx', 'csv', 'zip', 'xls', 'pdf', 'jpg', 'png'],
  },
  sdc: {
    id: 'sdc',
    name: 'StarCalc Spreadsheet',
    extension: 'sdc',
    mimeType: 'application/vnd.stardivision.calc',
    category: 'spreadsheet',
    description: 'StarOffice StarCalc legacy binary spreadsheet.',
    targetFormats: ['ods', 'xlsx', 'csv', 'zip'],
  },
  dif: {
    id: 'dif',
    name: 'Data Interchange Format',
    extension: 'dif',
    mimeType: 'text/plain',
    category: 'spreadsheet',
    description: 'Data Interchange Format for importing tabular spreadsheets.',
    targetFormats: ['csv', 'xlsx', 'zip'],
  },
  dbf: {
    id: 'dbf',
    name: 'dBase Database File',
    extension: 'dbf',
    mimeType: 'application/x-dbf',
    category: 'spreadsheet',
    description: 'dBase relational database management system table format.',
    targetFormats: ['csv', 'xlsx', 'zip'],
  },
  wk1: {
    id: 'wk1',
    name: 'Lotus 1-2-3 WK1',
    extension: 'wk1',
    mimeType: 'application/vnd.lotus-1-2-3',
    category: 'spreadsheet',
    description: 'Lotus 1-2-3 historical standard spreadsheet workbook.',
    targetFormats: ['xlsx', 'csv', 'zip'],
  },
  wks: {
    id: 'wks',
    name: 'Lotus 1-2-3 WKS',
    extension: 'wks',
    mimeType: 'application/vnd.lotus-1-2-3',
    category: 'spreadsheet',
    description: 'Lotus 1-2-3 Release 1 worksheet format.',
    targetFormats: ['xlsx', 'csv', 'zip'],
  },
  slk: {
    id: 'slk',
    name: 'Symbolic Link SLK',
    extension: 'slk',
    mimeType: 'text/spreadsheet',
    category: 'spreadsheet',
    description: 'Microsoft Symbolic Link (SYLK) text format for spreadsheets.',
    targetFormats: ['csv', 'xlsx', 'zip'],
  },
  qpw: {
    id: 'qpw',
    name: 'Quattro Pro Spreadsheet',
    extension: 'qpw',
    mimeType: 'application/x-quattro-pro',
    category: 'spreadsheet',
    description: 'Corel Quattro Pro spreadsheet document.',
    targetFormats: ['xlsx', 'csv', 'zip'],
  },
  prn: {
    id: 'prn',
    name: 'Lotus Space-Delimited PRN',
    extension: 'prn',
    mimeType: 'text/plain',
    category: 'spreadsheet',
    description: 'Space-formatted printable spreadsheet output text.',
    targetFormats: ['csv', 'txt', 'zip'],
  },
  ndjson: {
    id: 'ndjson',
    name: 'Newline Delimited JSON',
    extension: 'ndjson',
    mimeType: 'application/x-ndjson',
    category: 'data',
    description: 'Streaming structured data formatted with one valid JSON value per line.',
    targetFormats: ['json', 'csv', 'tsv', 'parquet', 'zip', 'xlsx', 'ods', 'xls'],
  },
  jsonl: {
    id: 'jsonl',
    name: 'JSON Lines',
    extension: 'jsonl',
    mimeType: 'application/x-jsonlines',
    category: 'data',
    description: 'Convenient format for storing records that can be processed one line at a time.',
    targetFormats: ['json', 'csv', 'tsv', 'parquet', 'zip', 'xlsx', 'ods', 'xls'],
  },
  tab: {
    id: 'tab',
    name: 'Tab-Delimited Data',
    extension: 'tab',
    mimeType: 'text/tab-separated-values',
    category: 'data',
    description: 'Tab-delimited text data table.',
    targetFormats: ['csv', 'json', 'xlsx', 'tsv', 'parquet', 'zip'],
  },
  parquet: {
    id: 'parquet',
    name: 'Apache Parquet Columnar Data',
    extension: 'parquet',
    mimeType: 'application/vnd.apache.parquet',
    category: 'data',
    description: 'Open-source columnar storage format optimized for high-performance analytics and queries.',
    targetFormats: ['json', 'csv', 'tsv', 'yaml', 'xlsx', 'ods', 'pdf', 'txt', 'xml', 'html', 'ndjson', 'xls'],
  },

  // 6. PRESENTATION (18 formats)
  pptx: {
    id: 'pptx',
    name: 'Microsoft PowerPoint (PPTX)',
    extension: 'pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    category: 'presentation',
    description: 'Microsoft PowerPoint OpenXML slide presentation standard.',
    targetFormats: ['pdf', 'html', 'odp', 'ppt', 'txt', 'zip', 'jpg', 'png', 'eps', 'md', 'emf'],
    optionsSchema: { orientation: true, imageDpi: true, jpegQuality: true },
  },
  ppt: {
    id: 'ppt',
    name: 'PowerPoint 97-2003 (PPT)',
    extension: 'ppt',
    mimeType: 'application/vnd.ms-powerpoint',
    category: 'presentation',
    description: 'Microsoft PowerPoint legacy binary presentation format.',
    targetFormats: ['pptx', 'pdf', 'html', 'txt', 'zip', 'jpg', 'png', 'odp', 'eps', 'md', 'emf'],
  },
  pptm: {
    id: 'pptm',
    name: 'PowerPoint Macro-Enabled PPTM',
    extension: 'pptm',
    mimeType: 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
    category: 'presentation',
    description: 'Microsoft PowerPoint macro-enabled OpenXML slide presentation.',
    targetFormats: ['zip', 'eps', 'html', 'jpg', 'md', 'odp', 'pdf', 'png', 'ppt', 'pptx', 'txt', 'emf'],
  },
  potx: {
    id: 'potx',
    name: 'PowerPoint Template POTX',
    extension: 'potx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.template',
    category: 'presentation',
    description: 'PowerPoint OpenXML presentation template.',
    targetFormats: ['pptx', 'pdf', 'zip', 'jpg', 'png', 'odp', 'ppt', 'emf'],
  },
  pot: {
    id: 'pot',
    name: 'PowerPoint Template POT',
    extension: 'pot',
    mimeType: 'application/vnd.ms-powerpoint',
    category: 'presentation',
    description: 'Legacy PowerPoint presentation template.',
    targetFormats: ['pptx', 'pdf', 'zip', 'odp', 'jpg', 'png', 'ppt', 'emf'],
  },
  ppsx: {
    id: 'ppsx',
    name: 'PowerPoint Show PPSX',
    extension: 'ppsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
    category: 'presentation',
    description: 'PowerPoint presentation designed to launch directly in full slideshow mode.',
    targetFormats: ['pptx', 'pdf', 'zip', 'html', 'txt', 'odp', 'eps', 'jpg', 'md', 'png', 'ppt'],
  },
  pps: {
    id: 'pps',
    name: 'PowerPoint Show PPS',
    extension: 'pps',
    mimeType: 'application/vnd.ms-powerpoint',
    category: 'presentation',
    description: 'Legacy PowerPoint slideshow binary file.',
    targetFormats: ['pptx', 'pdf', 'zip', 'html', 'txt', 'odp', 'ppt', 'jpg', 'png', 'eps', 'md'],
  },
  odp: {
    id: 'odp',
    name: 'OpenDocument Presentation (ODP)',
    extension: 'odp',
    mimeType: 'application/vnd.oasis.opendocument.presentation',
    category: 'presentation',
    description: 'OASIS OpenDocument Presentation standard used in LibreOffice Impress.',
    targetFormats: ['pptx', 'pdf', 'html', 'txt', 'zip', 'jpg', 'png', 'ppt', 'eps', 'md'],
  },
  otp: {
    id: 'otp',
    name: 'OpenDocument Presentation Template',
    extension: 'otp',
    mimeType: 'application/vnd.oasis.opendocument.presentation-template',
    category: 'presentation',
    description: 'OpenDocument slide presentation template.',
    targetFormats: ['odp', 'pptx', 'pdf', 'zip'],
  },
  fodp: {
    id: 'fodp',
    name: 'Flat XML ODF Presentation',
    extension: 'fodp',
    mimeType: 'application/vnd.oasis.opendocument.presentation-flat-xml',
    category: 'presentation',
    description: 'Flat single-XML file OpenDocument Presentation.',
    targetFormats: ['odp', 'pptx', 'pdf', 'zip'],
  },
  key: {
    id: 'key',
    name: 'Apple Keynote',
    extension: 'key',
    mimeType: 'application/x-iwork-keynote-sffkey',
    category: 'presentation',
    description: 'Apple iWork Keynote presentation slideshow file.',
    targetFormats: ['pptx', 'pdf', 'html', 'zip', 'jpg', 'png', 'ppt'],
  },
  keynotes: {
    id: 'keynotes',
    name: 'Keynote Bundle',
    extension: 'keynotes',
    mimeType: 'application/x-iwork-keynote-sffkey',
    category: 'presentation',
    description: 'Apple Keynote multi-slide bundle.',
    targetFormats: ['pptx', 'pdf', 'zip'],
  },
  sda: {
    id: 'sda',
    name: 'StarDraw Drawing',
    extension: 'sda',
    mimeType: 'application/vnd.stardivision.draw',
    category: 'presentation',
    description: 'StarOffice StarDraw drawing, rendered as PDF or page images.',
    targetFormats: ['pdf', 'jpg', 'png', 'bmp', 'zip'],
  },
  sxd: {
    id: 'sxd',
    name: 'OpenOffice 1.0 Draw',
    extension: 'sxd',
    mimeType: 'application/vnd.sun.xml.draw',
    category: 'presentation',
    description: 'Sun OpenOffice 1.x drawing, rendered as PDF or page images.',
    targetFormats: ['pdf', 'jpg', 'png', 'bmp', 'zip'],
  },
  sxi: {
    id: 'sxi',
    name: 'OpenOffice 1.0 Impress',
    extension: 'sxi',
    mimeType: 'application/vnd.sun.xml.impress',
    category: 'presentation',
    description: 'Sun OpenOffice 1.x Impress presentation slide file.',
    targetFormats: ['odp', 'pptx', 'pdf', 'zip'],
  },
  dps: {
    id: 'dps',
    name: 'Kingsoft Presentation DPS',
    extension: 'dps',
    mimeType: 'application/vnd.ms-powerpoint',
    category: 'presentation',
    description: 'WPS Office Kingsoft Presentation slide deck.',
    targetFormats: ['pptx', 'pdf', 'zip', 'html', 'txt', 'odp', 'ppt', 'jpg', 'png', 'eps', 'md'],
  },
  shw: {
    id: 'shw',
    name: 'Corel Presentations SHW',
    extension: 'shw',
    mimeType: 'application/x-corelpresentations',
    category: 'presentation',
    description: 'Corel Presentations slideshow presentation format.',
    targetFormats: ['zip'],
  },
  presentation: {
    id: 'presentation',
    name: 'Generic Presentation',
    extension: 'presentation',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    category: 'presentation',
    description: 'Generic OpenXML presentation slideshow file.',
    targetFormats: ['pdf', 'pptx', 'zip'],
  },

  // 7. IMAGE (42 formats)
  png: {
    id: 'png',
    name: 'PNG Image',
    extension: 'png',
    mimeType: 'image/png',
    category: 'image',
    description: 'Portable Network Graphics - Lossless raster format with alpha transparency support.',
    targetFormats: ['jpg', 'jpeg', 'webp', 'avif', 'tiff', 'gif', 'bmp', 'ico', 'pdf', 'zip', 'eps', 'icns', 'odd', 'png', 'ps', 'psd', 'xps', 'hocr', 'alto', 'svg'],
    optionsSchema: { quality: true, fit: true, background: true, stripMetadata: true, dpi: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  jpg: {
    id: 'jpg',
    name: 'JPG Image',
    extension: 'jpg',
    mimeType: 'image/jpeg',
    category: 'image',
    description: 'Joint Photographic Experts Group - Standard lossy image compression for photography.',
    targetFormats: ['png', 'webp', 'avif', 'tiff', 'gif', 'bmp', 'ico', 'pdf', 'zip', 'eps', 'jpg', 'odd', 'ps', 'psd', 'xps', 'hocr', 'alto', 'svg'],
    optionsSchema: { quality: true, fit: true, background: true, stripMetadata: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  jpeg: {
    id: 'jpeg',
    name: 'JPEG Image',
    extension: 'jpeg',
    mimeType: 'image/jpeg',
    category: 'image',
    description: 'Joint Photographic Experts Group standard image format.',
    targetFormats: ['png', 'webp', 'avif', 'tiff', 'gif', 'bmp', 'ico', 'pdf', 'zip', 'eps', 'jpg', 'odd', 'ps', 'psd', 'xps', 'hocr', 'alto', 'svg'],
    optionsSchema: { quality: true, fit: true, background: true, stripMetadata: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  webp: {
    id: 'webp',
    name: 'WebP Image',
    extension: 'webp',
    mimeType: 'image/webp',
    category: 'image',
    description: 'Modern web image format providing superior lossless and lossy compression.',
    targetFormats: ['png', 'jpg', 'jpeg', 'avif', 'tiff', 'gif', 'bmp', 'ico', 'pdf', 'zip', 'eps', 'odd', 'ps', 'psd', 'webp', 'avi', 'flv', 'mkv', 'mov', 'mp4', 'webm', 'wmv', 'hocr', 'alto', 'svg'],
    optionsSchema: { quality: true, fit: true, background: true, stripMetadata: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  avif: {
    id: 'avif',
    name: 'AVIF Image',
    extension: 'avif',
    mimeType: 'image/avif',
    category: 'image',
    description: 'Next-generation AV1 Image File Format delivering state-of-the-art compression.',
    targetFormats: ['png', 'jpg', 'webp', 'tiff', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'hocr', 'alto', 'svg'],
    optionsSchema: { quality: true, fit: true, background: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  tiff: {
    id: 'tiff',
    name: 'TIFF Image',
    extension: 'tiff',
    mimeType: 'image/tiff',
    category: 'image',
    description: 'Tagged Image File Format - High-depth raster format favored in publishing and printing.',
    targetFormats: ['png', 'jpg', 'webp', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'hocr', 'alto', 'svg'],
    optionsSchema: { background: true, quality: true, dpi: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  tif: {
    id: 'tif',
    name: 'TIF Image',
    extension: 'tif',
    mimeType: 'image/tiff',
    category: 'image',
    description: 'Short extension for Tagged Image File Format.',
    targetFormats: ['png', 'jpg', 'webp', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'hocr', 'alto', 'svg'],
    optionsSchema: { background: true, quality: true, dpi: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  gif: {
    id: 'gif',
    name: 'GIF Animation',
    extension: 'gif',
    mimeType: 'image/gif',
    category: 'image',
    description: 'Graphics Interchange Format with animated frame and transparency support.',
    targetFormats: ['png', 'webp', 'jpg', 'mp4', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'avi', 'flv', 'mkv', 'mov', 'webm', 'wmv', 'hocr', 'alto', 'svg'],
    optionsSchema: { background: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  bmp: {
    id: 'bmp',
    name: 'BMP Bitmap',
    extension: 'bmp',
    mimeType: 'image/bmp',
    category: 'image',
    description: 'Bitmap Image File - Uncompressed standard raster image.',
    targetFormats: ['png', 'jpg', 'webp', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'hocr', 'alto', 'svg'],
    optionsSchema: { background: true, colorDepth: true, dither: true, ocrEnabled: true, ocrLanguage: true, ocrMode: true },
  },
  svg: {
    id: 'svg',
    name: 'SVG Vector Graphics',
    extension: 'svg',
    mimeType: 'image/svg+xml',
    category: 'vector',
    description: 'Scalable Vector Graphics - XML-based resolution-independent 2D vector format.',
    targetFormats: ['png', 'jpg', 'webp', 'pdf', 'dxf', 'zip', 'eot', 'otf', 'ttf', 'woff', 'woff2', 'avif', 'bmp', 'eps', 'gif', 'ps', 'tiff', 'svg', 'emf', 'wmf', 'ico', 'odd', 'psd'],
    optionsSchema: {},
  },
  ico: {
    id: 'ico',
    name: 'ICO Favicon',
    extension: 'ico',
    mimeType: 'image/x-icon',
    category: 'image',
    description: 'Icon format used for website favicons and application icons.',
    targetFormats: ['png', 'jpg', 'webp', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'svg'],
    optionsSchema: { background: true, ocrEnabled: true, ocrLanguage: true },
  },
  cur: {
    id: 'cur',
    name: 'Windows Cursor',
    extension: 'cur',
    mimeType: 'image/x-icon',
    category: 'image',
    description: 'Windows mouse cursor graphic format.',
    targetFormats: ['png', 'ico', 'webp', 'svg'],
  },
  heic: {
    id: 'heic',
    name: 'High Efficiency Image (HEIC)',
    extension: 'heic',
    mimeType: 'image/heic',
    category: 'image',
    description: 'High Efficiency Image Container format adopted by modern Apple iOS cameras.',
    targetFormats: ['jpg', 'png', 'webp', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'svg'],
    optionsSchema: { background: true, quality: true, ocrEnabled: true, ocrLanguage: true },
  },
  heif: {
    id: 'heif',
    name: 'HEIF Image',
    extension: 'heif',
    mimeType: 'image/heif',
    category: 'image',
    description: 'High Efficiency Image File Format standardized by MPEG.',
    targetFormats: ['jpg', 'png', 'webp', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'svg'],
    optionsSchema: { background: true, quality: true, ocrEnabled: true, ocrLanguage: true },
  },
  jxl: {
    id: 'jxl',
    name: 'JPEG XL',
    extension: 'jxl',
    mimeType: 'image/jxl',
    category: 'image',
    description: 'JPEG XL (ISO/IEC 18181) image, lossy or lossless, with wide colour, high bit depth, transparency and animation.',
    targetFormats: ['avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'pdf', 'png', 'ps', 'psd', 'tiff', 'webp', 'svg'],
    optionsSchema: { background: true, quality: true },
  },
  psd: {
    id: 'psd',
    name: 'Adobe Photoshop PSD',
    extension: 'psd',
    mimeType: 'image/vnd.adobe.photoshop',
    category: 'image',
    description: 'Adobe Photoshop layered raster graphics document.',
    targetFormats: ['png', 'jpg', 'webp', 'pdf', 'tiff', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'svg'],
    optionsSchema: { background: true, ocrEnabled: true, ocrLanguage: true },
  },
  psb: {
    id: 'psb',
    name: 'Photoshop Large Document (PSB)',
    extension: 'psb',
    mimeType: 'image/vnd.adobe.photoshop',
    category: 'image',
    description: 'Photoshop Big format for large documents up to 300,000 pixels.',
    targetFormats: ['png', 'jpg', 'tiff', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp'],
    optionsSchema: { background: true, ocrEnabled: true, ocrLanguage: true },
  },
  raw: {
    id: 'raw',
    name: 'Digital Camera RAW',
    extension: 'raw',
    mimeType: 'image/x-raw',
    category: 'image',
    description: 'Minimally processed sensor data from digital cameras.',
    targetFormats: ['jpg', 'png', 'tiff', 'zip', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp', 'exr', 'ultrahdr'],
    optionsSchema: { background: true, ocrEnabled: true, ocrLanguage: true },
  },
  cr2: {
    id: 'cr2',
    name: 'Canon RAW 2 (CR2)',
    extension: 'cr2',
    mimeType: 'image/x-canon-cr2',
    category: 'image',
    description: 'Canon digital camera RAW image format Version 2.',
    targetFormats: ['jpg', 'png', 'tiff', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp', 'exr', 'ultrahdr'],
  },
  cr3: {
    id: 'cr3',
    name: 'Canon RAW 3 (CR3)',
    extension: 'cr3',
    mimeType: 'image/x-canon-cr3',
    category: 'image',
    description: 'Canon digital camera RAW image format Version 3.',
    targetFormats: ['jpg', 'png', 'tiff', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp', 'exr', 'ultrahdr'],
  },
  nef: {
    id: 'nef',
    name: 'Nikon Electronic Format (NEF)',
    extension: 'nef',
    mimeType: 'image/x-nikon-nef',
    category: 'image',
    description: 'Nikon digital SLR camera RAW image format.',
    targetFormats: ['jpg', 'png', 'tiff', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp', 'exr', 'ultrahdr'],
  },
  arw: {
    id: 'arw',
    name: 'Sony Alpha RAW (ARW)',
    extension: 'arw',
    mimeType: 'image/x-sony-arw',
    category: 'image',
    description: 'Sony Alpha digital camera RAW image format.',
    targetFormats: ['jpg', 'png', 'tiff', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp', 'exr', 'ultrahdr'],
  },
  dng: {
    id: 'dng',
    name: 'Digital Negative (DNG)',
    extension: 'dng',
    mimeType: 'image/x-adobe-dng',
    category: 'image',
    description: 'Adobe open standard digital negative RAW archival format.',
    targetFormats: ['jpg', 'png', 'tiff', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp', 'exr', 'ultrahdr'],
  },
  orf: {
    id: 'orf',
    name: 'Olympus RAW (ORF)',
    extension: 'orf',
    mimeType: 'image/x-olympus-orf',
    category: 'image',
    description: 'Olympus camera RAW digital photo format.',
    targetFormats: ['jpg', 'png', 'tiff', 'zip', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp'],
  },
  rw2: {
    id: 'rw2',
    name: 'Panasonic Lumix RAW',
    extension: 'rw2',
    mimeType: 'image/x-panasonic-rw2',
    category: 'image',
    description: 'Panasonic Lumix digital camera RAW format.',
    targetFormats: ['jpg', 'png', 'tiff', 'zip', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp'],
  },
  pef: {
    id: 'pef',
    name: 'Pentax RAW (PEF)',
    extension: 'pef',
    mimeType: 'image/x-pentax-pef',
    category: 'image',
    description: 'Pentax Electronic File camera RAW format.',
    targetFormats: ['jpg', 'png', 'tiff', 'zip', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp'],
  },
  raf: {
    id: 'raf',
    name: 'Fujifilm RAW (RAF)',
    extension: 'raf',
    mimeType: 'image/x-fuji-raf',
    category: 'image',
    description: 'Fujifilm X-Trans and FinePix camera RAW photo format.',
    targetFormats: ['jpg', 'png', 'tiff', 'zip', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'webp'],
  },
  xcf: {
    id: 'xcf',
    name: 'GIMP Image (XCF)',
    extension: 'xcf',
    mimeType: 'image/x-xcf',
    category: 'image',
    description: 'GNU Image Manipulation Program layered project format.',
    targetFormats: ['png', 'jpg', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'webp'],
  },
  ai: {
    id: 'ai',
    name: 'Adobe Illustrator Artwork',
    extension: 'ai',
    mimeType: 'application/illustrator',
    category: 'image',
    description: 'Adobe Illustrator vector graphics project format.',
    targetFormats: ['pdf', 'png', 'jpg', 'zip', 'eps', 'ps', 'svg', 'dxf', 'emf', 'wmf'],
  },
  eps: {
    id: 'eps',
    name: 'Encapsulated PostScript',
    extension: 'eps',
    mimeType: 'application/postscript',
    category: 'image',
    description: 'PostScript vector file format commonly used in commercial print houses.',
    targetFormats: ['pdf', 'svg', 'png', 'jpg', 'zip', 'dxf', 'avif', 'bmp', 'eps', 'gif', 'ps', 'tiff', 'webp', 'ico', 'odd', 'psd', 'emf', 'wmf'],
  },
  tga: {
    id: 'tga',
    name: 'Truevision TGA',
    extension: 'tga',
    mimeType: 'image/x-tga',
    category: 'image',
    description: 'Truevision Advanced Raster Graphics Adapter image format.',
    targetFormats: ['png', 'jpg', 'webp', 'bmp', 'zip', 'pdf', 'avif', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'svg'],
  },
  pcx: {
    id: 'pcx',
    name: 'Picture Exchange (PCX)',
    extension: 'pcx',
    mimeType: 'image/x-pcx',
    category: 'image',
    description: 'ZSoft PC Paintbrush historical PCX raster graphic.',
    targetFormats: ['png', 'jpg', 'bmp', 'zip'],
  },
  pnm: {
    id: 'pnm',
    name: 'Portable Anymap',
    extension: 'pnm',
    mimeType: 'image/x-portable-anymap',
    category: 'image',
    description: 'Netpbm portable anymap graphic file.',
    targetFormats: ['png', 'jpg', 'webp', 'zip', 'svg'],
  },
  pbm: {
    id: 'pbm',
    name: 'Portable Bitmap (PBM)',
    extension: 'pbm',
    mimeType: 'image/x-portable-bitmap',
    category: 'image',
    description: 'Netpbm 1-bit monochrome bitmap format.',
    targetFormats: ['png', 'jpg', 'bmp', 'zip', 'svg'],
  },
  pgm: {
    id: 'pgm',
    name: 'Portable Graymap (PGM)',
    extension: 'pgm',
    mimeType: 'image/x-portable-graymap',
    category: 'image',
    description: 'Netpbm 8-bit or 16-bit grayscale image format.',
    targetFormats: ['png', 'jpg', 'webp', 'zip', 'svg'],
  },
  ppm: {
    id: 'ppm',
    name: 'Portable Pixmap (PPM)',
    extension: 'ppm',
    mimeType: 'image/x-portable-pixmap',
    category: 'image',
    description: 'Netpbm 24-bit full RGB color pixmap format.',
    targetFormats: ['png', 'jpg', 'webp', 'zip', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'odd', 'ps', 'psd', 'tiff', 'svg'],
  },
  wbmp: {
    id: 'wbmp',
    name: 'Wireless Bitmap (WBMP)',
    extension: 'wbmp',
    mimeType: 'image/vnd.wap.wbmp',
    category: 'image',
    description: 'Wireless Application Protocol monochrome bitmap format.',
    targetFormats: ['png', 'jpg', 'gif', 'zip'],
  },
  exr: {
    id: 'exr',
    name: 'OpenEXR',
    extension: 'exr',
    mimeType: 'image/x-exr',
    category: 'image',
    description: 'Industrial Light & Magic high dynamic range raster format.',
    targetFormats: ['png', 'jpg', 'webp', 'tiff', 'pdf', 'zip', 'avif', 'bmp', 'exr', 'ultrahdr'],
    optionsSchema: { background: true, quality: true, outputDepth: true },
  },
  ultrahdr: {
    id: 'ultrahdr',
    name: 'Ultra HDR JPEG',
    extension: 'jpg',
    mimeType: 'image/jpeg',
    category: 'image',
    description: 'High dynamic range image with ISO 21496-1 gain map metadata.',
    targetFormats: ['jpg', 'png', 'webp', 'tiff', 'pdf', 'zip', 'exr'],
    optionsSchema: { background: true, quality: true, gainMap: true },
  },
  jfif: {
    id: 'jfif',
    name: 'JPEG File Interchange Format',
    extension: 'jfif',
    mimeType: 'image/jpeg',
    category: 'image',
    description: 'Standard JPEG File Interchange Format.',
    targetFormats: ['png', 'webp', 'pdf', 'zip', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'ps', 'psd', 'tiff', 'svg'],
  },
  jp2: {
    id: 'jp2',
    name: 'JPEG 2000 (JP2)',
    extension: 'jp2',
    mimeType: 'image/jp2',
    category: 'image',
    description: 'Wavelet-based high compression JPEG 2000 image format.',
    targetFormats: ['png', 'jpg', 'webp', 'pdf', 'zip'],
  },
  j2k: {
    id: 'j2k',
    name: 'JPEG 2000 Codestream',
    extension: 'j2k',
    mimeType: 'image/j2k',
    category: 'image',
    description: 'Raw JPEG 2000 code stream image.',
    targetFormats: ['png', 'jpg', 'webp', 'zip'],
  },
  dds: {
    id: 'dds',
    name: 'DirectDraw Surface (DDS)',
    extension: 'dds',
    mimeType: 'image/vnd-ms.dds',
    category: 'image',
    description: 'Microsoft DirectDraw Surface container for GPU texture maps.',
    targetFormats: ['png', 'jpg', 'zip'],
  },

  // 8. ARCHIVE (18 formats)
  zip: {
    id: 'zip',
    name: 'ZIP Archive',
    extension: 'zip',
    mimeType: 'application/zip',
    category: 'archive',
    description: 'Universal lossless compression archive container.',
    targetFormats: ['tar', 'gz', 'tgz', '7z', 'tar.bz2', 'tar.gz', 'zst', 'tar.zst'],
    optionsSchema: { compressionLevel: true, splitVolumeBytes: true, password: true },
  },
  tar: {
    id: 'tar',
    name: 'TAR Ball',
    extension: 'tar',
    mimeType: 'application/x-tar',
    category: 'archive',
    description: 'Tape archive file format commonly used for packaging unix collections.',
    targetFormats: ['zip', 'gz', 'tgz', '7z', 'tar.bz2', 'tar.gz', 'zst', 'tar.zst'],
  },
  gz: {
    id: 'gz',
    name: 'GZIP Compression',
    extension: 'gz',
    mimeType: 'application/gzip',
    category: 'archive',
    description: 'GNU zip single-file compression format.',
    targetFormats: ['zip', 'tar', '7z', 'tar.bz2', 'tar.gz', 'zst'],
  },
  tgz: {
    id: 'tgz',
    name: 'Gzipped TAR (TGZ)',
    extension: 'tgz',
    mimeType: 'application/gzip',
    category: 'archive',
    description: 'Tarball compressed using GNU zip.',
    targetFormats: ['zip', 'tar', '7z', 'tar.bz2', 'tar.gz', 'tar.zst'],
  },
  '7z': {
    id: '7z',
    name: '7-Zip Compressed Archive',
    extension: '7z',
    mimeType: 'application/x-7z-compressed',
    category: 'archive',
    description: 'Open-architecture high compression ratio LZMA/LZMA2 archive.',
    targetFormats: ['zip', 'tar', 'gz', 'tar.bz2', 'tar.gz', 'zst', 'tar.zst'],
    optionsSchema: { compressionLevel: true, archiveCoder: true, splitVolumeBytes: true, solid: true, password: true },
  },
  zst: {
    id: 'zst',
    name: 'Zstandard Compressed Archive',
    extension: 'zst',
    mimeType: 'application/zstd',
    category: 'archive',
    description: 'Real-time compression algorithm developed by Yann Collet with high compression ratios and ultra-fast decompression.',
    targetFormats: ['tar', 'zip', 'gz', 'bz2', 'tar.zst', 'zstd'],
    optionsSchema: { compressionLevel: true, zstdDict: true },
  },
  zstd: {
    id: 'zstd',
    name: 'Zstandard Archive',
    extension: 'zstd',
    mimeType: 'application/zstd',
    category: 'archive',
    description: 'High-speed lossless compression format RFC 8878.',
    targetFormats: ['tar', 'zip', 'gz', 'bz2', 'tar.zst', 'zst'],
    optionsSchema: { compressionLevel: true, zstdDict: true },
  },
  'tar.zst': {
    id: 'tar.zst',
    name: 'Zstandard Compressed Tarball',
    extension: 'tar.zst',
    mimeType: 'application/x-zstd-compressed-tar',
    category: 'archive',
    description: 'Tarball compressed using Zstandard algorithm.',
    targetFormats: ['zip', 'tar', 'gz', 'tgz', '7z', 'tar.bz2', 'tar.gz', 'zst'],
    optionsSchema: { compressionLevel: true },
  },
  tbz2: {
    id: 'tbz2',
    name: 'Bzip2 Compressed TAR',
    extension: 'tbz2',
    mimeType: 'application/x-bzip-compressed-tar',
    category: 'archive',
    description: 'Tar archive compressed with bzip2.',
    targetFormats: ['zip', 'tar', '7z', 'tar.bz2', 'tar.gz'],
  },
  xz: {
    id: 'xz',
    name: 'XZ Lossless Compression',
    extension: 'xz',
    mimeType: 'application/x-xz',
    category: 'archive',
    description: 'LZMA2 based high-ratio data compression format.',
    targetFormats: ['zip', 'tar', 'gz', '7z', 'tar.bz2', 'tar.gz'],
  },
  txz: {
    id: 'txz',
    name: 'XZ Compressed TAR',
    extension: 'txz',
    mimeType: 'application/x-xz',
    category: 'archive',
    description: 'Tar archive compressed with xz utility.',
    targetFormats: ['zip', 'tar'],
  },
  rar: {
    id: 'rar',
    name: 'WinRAR Compressed Archive',
    extension: 'rar',
    mimeType: 'application/vnd.rar',
    category: 'archive',
    description: 'Proprietary multi-volume error-recovery archive format by Eugene Roshal.',
    targetFormats: ['zip', 'tar', '7z', 'tar.bz2', 'tar.gz'],
    optionsSchema: { splitVolumeBytes: true },
  },
  cab: {
    id: 'cab',
    name: 'Microsoft Cabinet',
    extension: 'cab',
    mimeType: 'application/vnd.ms-cab-compressed',
    category: 'archive',
    description: 'Windows setup package compression archive.',
    targetFormats: ['zip', 'tar', '7z', 'tar.bz2', 'tar.gz'],
  },
  deb: {
    id: 'deb',
    name: 'Debian Software Package',
    extension: 'deb',
    mimeType: 'application/vnd.debian.binary-package',
    category: 'archive',
    description: 'Debian and Ubuntu Linux binary package archive.',
    targetFormats: ['tar', 'zip', '7z', 'tar.bz2', 'tar.gz'],
  },
  rpm: {
    id: 'rpm',
    name: 'Red Hat Package Manager',
    extension: 'rpm',
    mimeType: 'application/x-rpm',
    category: 'archive',
    description: 'Red Hat Enterprise Linux and Fedora software package.',
    targetFormats: ['tar', 'zip', '7z', 'tar.bz2', 'tar.gz'],
  },
  cpio: {
    id: 'cpio',
    name: 'CPIO Unix Archive',
    extension: 'cpio',
    mimeType: 'application/x-cpio',
    category: 'archive',
    description: 'Standard Unix file archiver format.',
    targetFormats: ['tar', 'zip', '7z', 'tar.bz2', 'tar.gz'],
  },
  iso: {
    id: 'iso',
    name: 'ISO 9660 Disc Image',
    extension: 'iso',
    mimeType: 'application/x-iso9660-image',
    category: 'archive',
    description: 'Optical disc file system sector image.',
    targetFormats: ['zip', 'tar', '7z', 'tar.bz2', 'tar.gz'],
  },
  dmg: {
    id: 'dmg',
    name: 'Apple Disk Image',
    extension: 'dmg',
    mimeType: 'application/x-apple-diskimage',
    category: 'archive',
    description: 'macOS mountable disk image archive.',
    targetFormats: ['zip', 'tar', '7z', 'tar.bz2', 'tar.gz'],
  },
  jar: {
    id: 'jar',
    name: 'Java Archive (JAR)',
    extension: 'jar',
    mimeType: 'application/java-archive',
    category: 'archive',
    description: 'Java class and asset packaging archive based on ZIP.',
    targetFormats: ['zip', 'tar', '7z', 'tar.bz2', 'tar.gz'],
  },
  war: {
    id: 'war',
    name: 'Web Application Archive',
    extension: 'war',
    mimeType: 'application/java-archive',
    category: 'archive',
    description: 'Java enterprise web application archive.',
    targetFormats: ['zip', 'tar'],
  },
  ear: {
    id: 'ear',
    name: 'Enterprise Application Archive',
    extension: 'ear',
    mimeType: 'application/java-archive',
    category: 'archive',
    description: 'Java EE enterprise packaging archive.',
    targetFormats: ['zip', 'tar'],
  },

  // 9. FONT & CAD (16 formats)
  ttf: {
    id: 'ttf',
    name: 'TrueType Font (TTF)',
    extension: 'ttf',
    mimeType: 'font/ttf',
    category: 'font',
    description: 'TrueType outline typography font standard created by Apple and Microsoft.',
    targetFormats: ['woff', 'woff2', 'eot', 'otf', 'svg', 'zip'],
  },
  otf: {
    id: 'otf',
    name: 'OpenType Font (OTF)',
    extension: 'otf',
    mimeType: 'font/otf',
    category: 'font',
    description: 'OpenType typography font standard with advanced typographic tables.',
    targetFormats: ['woff', 'woff2', 'ttf', 'eot', 'zip', 'svg'],
  },
  woff: {
    id: 'woff',
    name: 'Web Open Font Format 1.0',
    extension: 'woff',
    mimeType: 'font/woff',
    category: 'font',
    description: 'W3C Recommendation web font format with gzip compression.',
    targetFormats: ['woff2', 'ttf', 'otf', 'zip', 'eot', 'svg'],
  },
  woff2: {
    id: 'woff2',
    name: 'Web Open Font Format 2.0',
    extension: 'woff2',
    mimeType: 'font/woff2',
    category: 'font',
    description: 'Next-generation web font format using Brotli compression for minimal bandwidth.',
    targetFormats: ['woff', 'ttf', 'otf', 'zip', 'eot', 'svg'],
  },
  eot: {
    id: 'eot',
    name: 'Embedded OpenType',
    extension: 'eot',
    mimeType: 'application/vnd.ms-fontobject',
    category: 'font',
    description: 'Microsoft Internet Explorer legacy embedded web font format.',
    targetFormats: ['ttf', 'woff', 'woff2', 'zip', 'otf', 'svg'],
  },
  pfa: {
    id: 'pfa',
    name: 'PostScript Type 1 ASCII',
    extension: 'pfa',
    mimeType: 'font/x-font-type1',
    category: 'font',
    description: 'Adobe PostScript Type 1 font ASCII representation.',
    targetFormats: ['ttf', 'otf', 'zip'],
  },
  pfb: {
    id: 'pfb',
    name: 'PostScript Type 1 Binary',
    extension: 'pfb',
    mimeType: 'font/x-font-type1',
    category: 'font',
    description: 'Adobe PostScript Type 1 binary outline font.',
    targetFormats: ['ttf', 'otf', 'zip'],
  },
  bin: {
    id: 'bin',
    name: 'Macintosh MacBinary Font',
    extension: 'bin',
    mimeType: 'application/macbinary',
    category: 'font',
    description: 'MacBinary encoded legacy Macintosh outline font.',
    targetFormats: ['ttf', 'otf', 'zip'],
  },
  dfont: {
    id: 'dfont',
    name: 'Mac OS X Data Fork Font',
    extension: 'dfont',
    mimeType: 'application/x-dfont',
    category: 'font',
    description: 'Apple Mac OS X data fork font container.',
    targetFormats: ['ttf', 'otf', 'woff', 'zip'],
  },
  dwg: {
    id: 'dwg',
    name: 'AutoCAD Drawing (DWG)',
    extension: 'dwg',
    mimeType: 'image/vnd.dwg',
    category: 'cad',
    description: 'Autodesk AutoCAD binary 2D and 3D computer-aided design format.',
    targetFormats: ['dxf', 'dwg', 'pdf', 'svg', 'png', 'zip', 'jpg', 'bmp', 'gif', 'tiff', 'eps', 'wmf', 'cgm'],
  },
  dxf: {
    id: 'dxf',
    name: 'Drawing Exchange Format (DXF)',
    extension: 'dxf',
    mimeType: 'image/vnd.dxf',
    category: 'cad',
    description: 'AutoCAD ASCII vector drawing interchange format.',
    targetFormats: ['dwg', 'pdf', 'svg', 'png', 'zip', 'jpg', 'bmp', 'gif', 'tiff', 'eps', 'wmf', 'cgm'],
  },
  step: {
    id: 'step',
    name: 'STEP 3D CAD Exchange',
    extension: 'step',
    mimeType: 'application/step',
    category: 'cad',
    description: 'Standard for the Exchange of Product Model Data (ISO 10303-21).',
    targetFormats: ['stp', 'iges', 'igs', 'stl', 'obj', 'dxf', 'zip'],
    available: true,
  },
  stp: {
    id: 'stp',
    name: 'STP 3D CAD File',
    extension: 'stp',
    mimeType: 'application/step',
    category: 'cad',
    description: 'ISO-standard STEP 3D CAD solid model geometry interchange.',
    targetFormats: ['step', 'iges', 'igs', 'stl', 'obj', 'dxf', 'zip'],
    available: true,
  },
  iges: {
    id: 'iges',
    name: 'Initial Graphics Exchange (IGES)',
    extension: 'iges',
    mimeType: 'application/iges',
    category: 'cad',
    description: 'ANSI standard digital representation of CAD surface geometry.',
    targetFormats: ['igs', 'step', 'stp', 'stl', 'obj', 'dxf', 'zip'],
    available: true,
  },
  igs: {
    id: 'igs',
    name: 'IGS Surface Model',
    extension: 'igs',
    mimeType: 'application/iges',
    category: 'cad',
    description: 'IGES CAD file short extension.',
    targetFormats: ['iges', 'step', 'stp', 'stl', 'obj', 'dxf', 'zip'],
    available: true,
  },
  stl: {
    id: 'stl',
    name: 'Stereolithography 3D (STL)',
    extension: 'stl',
    mimeType: 'model/stl',
    category: 'cad',
    description: 'Stereolithography triangular mesh geometry for 3D printing and CAD.',
    targetFormats: ['obj', 'step', 'stp', 'iges', 'igs', 'dxf', 'zip'],
  },
  obj: {
    id: 'obj',
    name: 'Wavefront 3D Object (OBJ)',
    extension: 'obj',
    mimeType: 'model/obj',
    category: 'cad',
    description: 'Wavefront 3D geometry format representing vertices, normals, and polygonal faces.',
    targetFormats: ['stl', 'step', 'stp', 'iges', 'igs', 'dxf', 'zip'],
  },
  svgfont: {
    id: 'svgfont',
    name: 'SVG Font Glyphs',
    extension: 'svg',
    mimeType: 'image/svg+xml',
    category: 'font',
    description: 'W3C SVG specification glyph outline font representation.',
    targetFormats: ['ttf', 'woff', 'woff2', 'zip'],
  },

  // 11. EXPANDED UNIVERSAL FORMAT MATRIX (66 formats)
  'tar.bz2': {
    id: 'tar.bz2',
    name: 'Bzip2 Compressed Tarball',
    extension: 'tar.bz2',
    mimeType: 'application/x-bzip-compressed-tar',
    category: 'archive',
    description: 'Tar archive compressed with bzip2 high-ratio block-sorting algorithm.',
    targetFormats: ['7z', 'tar', 'tar.gz', 'zip', 'tar.bz2'],
    optionsSchema: {compressionLevel:true},
  },
  'tar.gz': {
    id: 'tar.gz',
    name: 'Gzip Compressed Tarball',
    extension: 'tar.gz',
    mimeType: 'application/gzip',
    category: 'archive',
    description: 'Tar archive compressed using standard GNU zip.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'zip', 'tar.gz'],
    optionsSchema: {compressionLevel:true},
  },
  ace: {
    id: 'ace',
    name: 'ACE Compressed Archive',
    extension: 'ace',
    mimeType: 'application/x-ace-compressed',
    category: 'archive',
    description: 'WinAce compressed data archive container.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
    available: false,
  },
  alz: {
    id: 'alz',
    name: 'ALZip Archive',
    extension: 'alz',
    mimeType: 'application/x-alz-compressed',
    category: 'archive',
    description: 'ALZip proprietary compressed archive file format.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
    available: false,
  },
  arc: {
    id: 'arc',
    name: 'ARC Archive',
    extension: 'arc',
    mimeType: 'application/x-arc',
    category: 'archive',
    description: 'Standard lossless data compression and archive format by SEA.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
    available: false,
  },
  arj: {
    id: 'arj',
    name: 'ARJ Compressed Archive',
    extension: 'arj',
    mimeType: 'application/x-arj',
    category: 'archive',
    description: 'Archived by Robert Jung high-compression archive format.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  bz: {
    id: 'bz',
    name: 'Bzip Compressed File',
    extension: 'bz',
    mimeType: 'application/x-bzip',
    category: 'archive',
    description: 'Legacy Burrows-Wheeler block-sorting compressed file.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  bz2: {
    id: 'bz2',
    name: 'Bzip2 Compressed File',
    extension: 'bz2',
    mimeType: 'application/x-bzip2',
    category: 'archive',
    description: 'High-ratio Burrows-Wheeler compressed data file.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  img: {
    id: 'img',
    name: 'Disk Image File',
    extension: 'img',
    mimeType: 'application/x-raw-disk-image',
    category: 'archive',
    description: 'Raw sector-by-sector disk image file.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  lha: {
    id: 'lha',
    name: 'LHA Compressed Archive',
    extension: 'lha',
    mimeType: 'application/x-lzh-compressed',
    category: 'archive',
    description: 'Lempel-Ziv and Haruyasu compressed archive file.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  lz: {
    id: 'lz',
    name: 'Lzip Compressed File',
    extension: 'lz',
    mimeType: 'application/x-lzip',
    category: 'archive',
    description: 'LZMA-based compressed file format designed for long-term data archiving.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  lzma: {
    id: 'lzma',
    name: 'LZMA Stream Archive',
    extension: 'lzma',
    mimeType: 'application/x-lzma',
    category: 'archive',
    description: 'Lempel-Ziv-Markov chain algorithm compressed archive.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  lzo: {
    id: 'lzo',
    name: 'LZO Compressed File',
    extension: 'lzo',
    mimeType: 'application/x-lzop',
    category: 'archive',
    description: 'Lempel-Ziv-Oberhumer real-time data compression format.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  rz: {
    id: 'rz',
    name: 'Rzip Compressed Archive',
    extension: 'rz',
    mimeType: 'application/x-rzip',
    category: 'archive',
    description: 'Long-distance redundancy compression archive file.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
    available: false,
  },
  'tar.7z': {
    id: 'tar.7z',
    name: '7-Zip Compressed Tarball',
    extension: 'tar.7z',
    mimeType: 'application/x-7z-compressed',
    category: 'archive',
    description: 'Tar archive compressed with 7-Zip LZMA/LZMA2.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  'tar.bz': {
    id: 'tar.bz',
    name: 'Bzip Compressed Tarball',
    extension: 'tar.bz',
    mimeType: 'application/x-bzip-compressed-tar',
    category: 'archive',
    description: 'Tar archive compressed with bzip.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  'tar.lzo': {
    id: 'tar.lzo',
    name: 'LZO Compressed Tarball',
    extension: 'tar.lzo',
    mimeType: 'application/x-lzop',
    category: 'archive',
    description: 'Tar archive compressed with LZO high-speed algorithm.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  'tar.xz': {
    id: 'tar.xz',
    name: 'XZ Compressed Tarball',
    extension: 'tar.xz',
    mimeType: 'application/x-xz-compressed-tar',
    category: 'archive',
    description: 'Tar archive compressed with LZMA2 XZ algorithm.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  'tar.z': {
    id: 'tar.z',
    name: 'Compress Compressed Tarball',
    extension: 'tar.z',
    mimeType: 'application/x-compress',
    category: 'archive',
    description: 'UNIX compress compressed tarball archive.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  tbz: {
    id: 'tbz',
    name: 'TBZ Compressed Archive',
    extension: 'tbz',
    mimeType: 'application/x-bzip-compressed-tar',
    category: 'archive',
    description: 'Short extension for bzip-compressed tarball.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  tz: {
    id: 'tz',
    name: 'TZ Compressed Archive',
    extension: 'tz',
    mimeType: 'application/x-compress',
    category: 'archive',
    description: 'Compressed tar archive with .tz extension.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  tzo: {
    id: 'tzo',
    name: 'TZO Compressed Archive',
    extension: 'tzo',
    mimeType: 'application/x-lzop',
    category: 'archive',
    description: 'Tarball compressed using LZOP with short extension.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  z: {
    id: 'z',
    name: 'UNIX Compressed File',
    extension: 'z',
    mimeType: 'application/x-compress',
    category: 'archive',
    description: 'Traditional UNIX LZW compressed single file.',
    targetFormats: ['7z', 'tar', 'tar.bz2', 'tar.gz', 'zip'],
    optionsSchema: {compressionLevel:true},
  },
  aifc: {
    id: 'aifc',
    name: 'Compressed AIFF Audio',
    extension: 'aifc',
    mimeType: 'audio/x-aifc',
    category: 'audio',
    description: 'Audio Interchange File Format with compression support.',
    targetFormats: ['aac', 'aifc', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma'],
    optionsSchema: {audioBitrate:true,audioChannels:true,audioSampleRate:true},
  },
  dss: {
    id: 'dss',
    name: 'Digital Speech Standard',
    extension: 'dss',
    mimeType: 'audio/x-dss',
    category: 'audio',
    description: 'Proprietary voice recording format developed for voice dictation.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma'],
    optionsSchema: {audioBitrate:true,audioChannels:true,audioSampleRate:true},
  },
  m4b: {
    id: 'm4b',
    name: 'MPEG-4 Audio Book',
    extension: 'm4b',
    mimeType: 'audio/mp4',
    category: 'audio',
    description: 'AAC-encoded audiobook container with chapter bookmarks.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'm4b', 'mp3', 'wav', 'wma'],
    optionsSchema: {audioBitrate:true,audioChannels:true,audioSampleRate:true},
  },
  oga: {
    id: 'oga',
    name: 'Ogg Audio',
    extension: 'oga',
    mimeType: 'audio/ogg',
    category: 'audio',
    description: 'Ogg container restricted strictly to audio data streams.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'oga', 'wav', 'wma'],
    optionsSchema: {audioBitrate:true,audioChannels:true,audioSampleRate:true},
  },
  weba: {
    id: 'weba',
    name: 'WebM Audio',
    extension: 'weba',
    mimeType: 'audio/webm',
    category: 'audio',
    description: 'WebM container dedicated to Opus or Vorbis audio playback in web browsers.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'weba', 'wma'],
    optionsSchema: {audioBitrate:true,audioChannels:true,audioSampleRate:true},
  },
  '3gpp': {
    id: '3gpp',
    name: '3GPP Multimedia File',
    extension: '3gpp',
    mimeType: 'video/3gpp',
    category: 'video',
    description: '3rd Generation Partnership Project mobile video and audio container.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', '3gpp', 'avi', 'flv', 'mkv', 'mov', 'mp4', 'webm', 'wmv'],
    optionsSchema: {videoResolution:true,videoFps:true,audioBitrate:true},
  },
  cavs: {
    id: 'cavs',
    name: 'Chinese AVS Video',
    extension: 'cavs',
    mimeType: 'video/cavs',
    category: 'video',
    description: 'Audio Video Coding Standard video stream format.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'cavs', 'flv', 'mkv', 'mov', 'mp4', 'webm', 'wmv'],
    optionsSchema: {videoResolution:true,videoFps:true},
  },
  dv: {
    id: 'dv',
    name: 'Digital Video',
    extension: 'dv',
    mimeType: 'video/x-dv',
    category: 'video',
    description: 'Digital Video stream recorded by camcorders using DCT compression.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'dv', 'flv', 'mkv', 'mov', 'mp4', 'webm', 'wmv'],
    optionsSchema: {videoResolution:true,videoFps:true},
  },
  dvr: {
    id: 'dvr',
    name: 'Microsoft DVR-MS Recording',
    extension: 'dvr',
    mimeType: 'video/x-ms-dvr',
    category: 'video',
    description: 'Digital Video Recording file created by Windows Media Center.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'dvr', 'flv', 'mkv', 'mov', 'mp4', 'webm', 'wmv'],
    optionsSchema: {videoResolution:true,videoFps:true},
  },
  mod: {
    id: 'mod',
    name: 'Camcorder MOD Video',
    extension: 'mod',
    mimeType: 'video/x-mod',
    category: 'video',
    description: 'MPEG-2 based video format used by digital video camcorders.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mkv', 'mod', 'mov', 'mp4', 'webm', 'wmv'],
    optionsSchema: {videoResolution:true,videoFps:true},
  },
  mxf: {
    id: 'mxf',
    name: 'Material Exchange Format',
    extension: 'mxf',
    mimeType: 'application/mxf',
    category: 'video',
    description: 'SMPTE standard professional digital video and audio container.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mkv', 'mov', 'mp4', 'mxf', 'webm', 'wmv'],
    optionsSchema: {videoResolution:true,videoFps:true,videoCodec:true},
  },
  swf: {
    id: 'swf',
    name: 'Shockwave Flash Movie',
    extension: 'swf',
    mimeType: 'application/x-shockwave-flash',
    category: 'video',
    description: 'Adobe Flash vector animations and interactive video stream format.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mkv', 'mov', 'mp4', 'swf', 'webm', 'wmv'],
    optionsSchema: {videoResolution:true,videoFps:true},
  },
  wtv: {
    id: 'wtv',
    name: 'Windows Recorded TV Show',
    extension: 'wtv',
    mimeType: 'video/x-ms-wtv',
    category: 'video',
    description: 'Windows Media Center TV broadcast capture container.',
    targetFormats: ['aac', 'aiff', 'flac', 'm4a', 'mp3', 'wav', 'wma', 'gif', 'webp', 'avi', 'flv', 'mkv', 'mov', 'mp4', 'webm', 'wmv', 'wtv'],
    optionsSchema: {videoResolution:true,videoFps:true},
  },
  cdr: {
    id: 'cdr',
    name: 'CorelDRAW Vector Graphic',
    extension: 'cdr',
    mimeType: 'application/vnd.corel-draw',
    category: 'vector',
    description: 'CorelDRAW proprietary vector illustration and design file format.',
    targetFormats: ['pdf', 'eps', 'png', 'ps', 'svg', 'dxf', 'emf', 'wmf'],
    optionsSchema: {quality:true},
  },
  cgm: {
    id: 'cgm',
    name: 'Computer Graphics Metafile',
    extension: 'cgm',
    mimeType: 'image/cgm',
    category: 'vector',
    description: 'ISO standard 2D vector and raster graphics interchange format.',
    targetFormats: ['pdf', 'eps', 'jpg', 'png', 'ps', 'svg', 'dxf', 'emf', 'wmf'],
    optionsSchema: {},
    available: true,
  },
  dwf: {
    id: 'dwf',
    name: 'Design Web Format (DWF)',
    extension: 'dwf',
    mimeType: 'drawing/x-dwf',
    category: 'cad',
    description: 'Autodesk compact vector format for distributing CAD engineering data.',
    targetFormats: ['dxf', 'pdf', 'bmp', 'eps', 'gif', 'jpg', 'png', 'tiff', 'svg'],
    optionsSchema: {},
    available: false,
  },
  emf: {
    id: 'emf',
    name: 'Enhanced Metafile (EMF)',
    extension: 'emf',
    mimeType: 'image/emf',
    category: 'vector',
    description: '32-bit Windows GDI vector graphic metafile format.',
    targetFormats: ['pdf', 'eps', 'jpg', 'png', 'ps', 'svg', 'dxf', 'avif', 'bmp', 'gif', 'ico', 'odd', 'psd', 'tiff', 'webp', 'emf', 'wmf'],
    optionsSchema: {dpi:true},
    available: true,
  },
  ps: {
    id: 'ps',
    name: 'PostScript Document (PS)',
    extension: 'ps',
    mimeType: 'application/postscript',
    category: 'vector',
    description: 'Adobe PostScript page description language vector format.',
    targetFormats: ['dxf', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'jpg', 'png', 'ps', 'tiff', 'webp', 'svg', 'ico', 'odd', 'psd', 'emf', 'wmf'],
    optionsSchema: {pages:true,dpi:true},
  },
  sk: {
    id: 'sk',
    name: 'Sketch Vector Graphic',
    extension: 'sk',
    mimeType: 'application/x-sketch',
    category: 'vector',
    description: 'Vector graphic document format used by Sketch and open vector tools.',
    targetFormats: ['dxf', 'pdf', 'eps', 'png', 'ps', 'svg'],
    optionsSchema: {},
    available: false,
  },
  sk1: {
    id: 'sk1',
    name: 'sK1 Vector Graphic',
    extension: 'sk1',
    mimeType: 'application/x-sk1',
    category: 'vector',
    description: 'Open-source sK1 multi-page vector graphics illustration format.',
    targetFormats: ['dxf', 'pdf', 'eps', 'png', 'ps', 'svg'],
    optionsSchema: {},
    available: false,
  },
  svgz: {
    id: 'svgz',
    name: 'Compressed SVG',
    extension: 'svgz',
    mimeType: 'image/svg+xml-compressed',
    category: 'vector',
    description: 'Gzip compressed Scalable Vector Graphics document.',
    targetFormats: ['dxf', 'pdf', 'avif', 'bmp', 'eps', 'gif', 'jpg', 'png', 'ps', 'tiff', 'webp', 'svg', 'emf', 'wmf', 'ico', 'odd', 'psd'],
    optionsSchema: {quality:true},
  },
  vsd: {
    id: 'vsd',
    name: 'Microsoft Visio Drawing',
    extension: 'vsd',
    mimeType: 'application/vnd.visio',
    category: 'vector',
    description: 'Microsoft Visio technical diagrams and vector schematics format.',
    targetFormats: ['dxf', 'pdf', 'eps', 'png', 'ps', 'svg', 'emf', 'wmf'],
    optionsSchema: {pages:true},
  },
  wmf: {
    id: 'wmf',
    name: 'Windows Metafile (WMF)',
    extension: 'wmf',
    mimeType: 'image/wmf',
    category: 'vector',
    description: '16-bit Windows GDI vector and bitmap graphic metafile.',
    targetFormats: ['pdf', 'eps', 'jpg', 'png', 'ps', 'svg', 'dxf', 'emf', 'wmf'],
    optionsSchema: {},
    available: true,
  },
  '3fr': {
    id: '3fr',
    name: 'Hasselblad 3F RAW Image',
    extension: '3fr',
    mimeType: 'image/x-hasselblad-3fr',
    category: 'image',
    description: 'Hasselblad camera raw photograph uncompressed sensor data.',
    targetFormats: ['pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'png', 'ps', 'psd', 'tiff', 'webp'],
    optionsSchema: { background: true,quality:true},
  },
  crw: {
    id: 'crw',
    name: 'Canon RAW CIFF Image',
    extension: 'crw',
    mimeType: 'image/x-canon-crw',
    category: 'image',
    description: 'Canon Camera Image File Format early legacy RAW image.',
    targetFormats: ['pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'png', 'ps', 'psd', 'tiff', 'webp'],
    optionsSchema: { background: true,quality:true},
  },
  dcr: {
    id: 'dcr',
    name: 'Kodak RAW Image',
    extension: 'dcr',
    mimeType: 'image/x-kodak-dcr',
    category: 'image',
    description: 'Kodak digital camera uncompressed raw sensor photograph.',
    targetFormats: ['pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'png', 'ps', 'psd', 'tiff', 'webp'],
    optionsSchema: { background: true,quality:true},
  },
  erf: {
    id: 'erf',
    name: 'Epson RAW Image',
    extension: 'erf',
    mimeType: 'image/x-epson-erf',
    category: 'image',
    description: 'Epson digital camera uncompressed raw image file.',
    targetFormats: ['pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'png', 'ps', 'psd', 'tiff', 'webp'],
    optionsSchema: { background: true,quality:true},
  },
  icns: {
    id: 'icns',
    name: 'Apple Icon Image (ICNS)',
    extension: 'icns',
    mimeType: 'image/x-icns',
    category: 'image',
    description: 'Apple macOS application icon container supporting 16x16 to 1024x1024 Retina.',
    targetFormats: ['png', 'svg'],
    optionsSchema: { background: true},
  },
  mos: {
    id: 'mos',
    name: 'Leaf Camera RAW Image',
    extension: 'mos',
    mimeType: 'image/x-leaf-mos',
    category: 'image',
    description: 'Leaf Aptus digital camera raw photograph capture.',
    targetFormats: ['pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'png', 'ps', 'psd', 'tiff', 'webp'],
    optionsSchema: { background: true,quality:true},
  },
  mrw: {
    id: 'mrw',
    name: 'Minolta RAW Image',
    extension: 'mrw',
    mimeType: 'image/x-minolta-mrw',
    category: 'image',
    description: 'Konica Minolta camera raw photograph uncompressed data.',
    targetFormats: ['pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'png', 'ps', 'psd', 'tiff', 'webp'],
    optionsSchema: { background: true,quality:true},
  },
  x3f: {
    id: 'x3f',
    name: 'Sigma Foveon RAW Image',
    extension: 'x3f',
    mimeType: 'image/x-sigma-x3f',
    category: 'image',
    description: 'Sigma direct image three-layer Foveon X3 raw photograph.',
    targetFormats: ['pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'png', 'ps', 'psd', 'tiff', 'webp'],
    optionsSchema: { background: true,quality:true},
  },
  hwp: {
    id: 'hwp',
    name: 'Hancom Hangul Word Processor',
    extension: 'hwp',
    mimeType: 'application/x-hwp',
    category: 'document',
    description: 'Standard Korean word processor document format by Hancom.',
    targetFormats: ['hwpx', 'doc', 'docx', 'html', 'odt', 'pdf', 'rtf', 'txt', 'md', 'jpg', 'png', 'xps'],
    optionsSchema: {pages:true},
  },
  hwpx: {
    id: 'hwpx',
    name: 'Hancom Hangul Word Processor XML',
    extension: 'hwpx',
    mimeType: 'application/hwp+zip',
    category: 'document',
    description: 'KS X 6101 Standard Open Packaging Convention XML-based Korean word processor document.',
    targetFormats: ['hwp', 'doc', 'docx', 'html', 'odt', 'pdf', 'rtf', 'txt', 'md', 'jpg', 'png', 'xps'],
    optionsSchema: {pages:true},
  },
  lwp: {
    id: 'lwp',
    name: 'Lotus Word Pro Document',
    extension: 'lwp',
    mimeType: 'application/vnd.lotus-wordpro',
    category: 'document',
    description: 'IBM Lotus SmartSuite Word Pro document file format.',
    targetFormats: ['doc', 'docx', 'html', 'md', 'odt', 'pdf', 'rtf', 'txt', 'jpg', 'png'],
    optionsSchema: {pages:true},
  },
  odd: {
    id: 'odd',
    name: 'OpenDocument Drawing Template',
    extension: 'odd',
    mimeType: 'application/vnd.oasis.opendocument.graphics-template',
    category: 'document',
    description: 'OASIS OpenDocument XML-based vector drawing template.',
    targetFormats: ['pdf', 'avif', 'bmp', 'eps', 'gif', 'ico', 'jpg', 'odd', 'png', 'ps', 'psd', 'tiff', 'webp'],
  },
  odg: {
    id: 'odg',
    name: 'OpenDocument Drawing Graphic',
    extension: 'odg',
    mimeType: 'application/vnd.oasis.opendocument.graphics',
    category: 'document',
    description: 'OASIS standard vector drawing and graphics document format.',
    targetFormats: ['pdf', 'bmp', 'jpg', 'png'],
  },
  pub: {
    id: 'pub',
    name: 'Microsoft Publisher Document',
    extension: 'pub',
    mimeType: 'application/x-mspublisher',
    category: 'document',
    description: 'Microsoft Publisher desktop publishing layout and document format.',
    targetFormats: ['pdf', 'bmp', 'jpg', 'png'],
    optionsSchema: {pages:true},
  },
  azw4: {
    id: 'azw4',
    name: 'Amazon Print Replica eBook',
    extension: 'azw4',
    mimeType: 'application/vnd.amazon.ebook',
    category: 'ebook',
    description: 'Amazon Kindle Print Replica wrapped PDF electronic book.',
    targetFormats: ['pdf', 'rtf', 'txt', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb'],
    optionsSchema: {pages:true},
  },
  cbc: {
    id: 'cbc',
    name: 'Comic Book Collection',
    extension: 'cbc',
    mimeType: 'application/x-cbc',
    category: 'ebook',
    description: 'Composite digital comic book archive format.',
    targetFormats: ['pdf', 'rtf', 'txt', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb'],
    optionsSchema: {quality:true},
  },
  htmlz: {
    id: 'htmlz',
    name: 'Zipped HTML eBook',
    extension: 'htmlz',
    mimeType: 'application/x-htmlz',
    category: 'ebook',
    description: 'Zipped HTML document package containing images and stylesheets.',
    targetFormats: ['pdf', 'rtf', 'txt', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb'],
  },
  pml: {
    id: 'pml',
    name: 'Palm Markup Language eBook',
    extension: 'pml',
    mimeType: 'application/x-pml',
    category: 'ebook',
    description: 'Palm eReader formatted markup language digital book.',
    targetFormats: ['pdf', 'rtf', 'txt', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb'],
  },
  txtz: {
    id: 'txtz',
    name: 'Zipped Plain Text eBook',
    extension: 'txtz',
    mimeType: 'application/x-txtz',
    category: 'ebook',
    description: 'Zipped UTF-8 plain text ebook container with metadata.',
    targetFormats: ['pdf', 'rtf', 'txt', 'azw3', 'epub', 'lrf', 'mobi', 'oeb', 'pdb'],
  },
  oeb: {
    id: 'oeb',
    name: 'Open eBook Publication',
    extension: 'oeb',
    mimeType: 'application/x-oeb1-package+xml',
    category: 'ebook',
    description: 'Open eBook Publication Structure legacy digital ebook format.',
    targetFormats: ['epub', 'pdf', 'mobi'],
  },
  et: {
    id: 'et',
    name: 'Kingsoft WPS Spreadsheet',
    extension: 'et',
    mimeType: 'application/kset',
    category: 'spreadsheet',
    description: 'Kingsoft WPS Office workbook spreadsheet format.',
    targetFormats: ['html', 'pdf', 'jpg', 'png', 'csv', 'ods', 'xls', 'xlsx'],
    optionsSchema: {delimiter:true,hasHeaders:true,sheetIndex:true},
  },
}, SUBTITLE_DEFINITIONS, LOTUS_RELEASE3_DEFINITIONS);

export const CATEGORY_LABELS: Record<FormatCategory, string> = {
  image: 'Images', document: 'Documents', archive: 'Archives', video: 'Video', audio: 'Audio', subtitle: 'Subtitles', ebook: 'Ebooks',
  spreadsheet: 'Spreadsheets', presentation: 'Presentations', data: 'Data & Tables', vector: 'Vector', font: 'Fonts', cad: 'CAD & 3D',
};
export const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS) as FormatCategory[];
const categoryCounts = new Map<FormatCategory, number>();
for (const f of Object.values(FORMAT_REGISTRY)) categoryCounts.set(f.category, (categoryCounts.get(f.category) ?? 0) + 1);
export const CATEGORIES: { id: FormatCategory; label: string; count: number }[] = CATEGORY_ORDER.map((id) => ({ id, label: CATEGORY_LABELS[id], count: categoryCounts.get(id) ?? 0 }));

export function getFormatByExtension(ext: string): FormatDefinition | undefined {
  const cleanExt = ext.toLowerCase().replace(/^\./, '').trim();
  return Object.hasOwn(FORMAT_REGISTRY, cleanExt) ? FORMAT_REGISTRY[cleanExt] : undefined;
}

export function detectFormatFromFilename(filename: string): FormatDefinition | undefined {
  if (filename.toLowerCase().endsWith('.tar.bz2')) {
    return undefined; // Per format detector contract: tar.bz2 is unhandled by simple extension detector
  }
  const parts = filename.split('.');
  if (parts.length <= 1) return undefined;
  const ext = parts[parts.length - 1];
  return getFormatByExtension(ext);
}

export function getAllFormats(): FormatDefinition[] {
  return Object.values(FORMAT_REGISTRY);
}

export function getFormatsByCategory(category: FormatCategory): FormatDefinition[] {
  return getAllFormats().filter((f) => f.category === category);
}

export function getAvailableTargetFormats(sourceFormatId: string): FormatDefinition[] {
  const source = getFormatByExtension(sourceFormatId);
  if (!source) return [];
  return source.targetFormats
    .map((targetId) => getFormatByExtension(targetId))
    .filter((def): def is FormatDefinition => def !== undefined && def.available !== false);
}

/**
 * Actionable hint appended to unsupported-pair refusals when the requested target corresponds to an
 * option or multi-step workflow (for example, PDF/A via `targetFormat: "pdf"` + `options.pdfStandard`,
 * or image OCR text via `targetFormat: "pdf"` with `options.ocrEnabled: true` / an `ocr` task).
 */
export function unsupportedPairGuidance(sourceDef: FormatDefinition, targetId: string): string {
  const cleanTarget = targetId.toLowerCase().replace(/^\./, '').trim();
  if (cleanTarget === 'pdfa' && sourceDef.targetFormats.includes('pdf')) {
    return ' To produce PDF/A, set targetFormat to "pdf" with options.pdfStandard (for example "pdfa-2b") or options.pdfa.';
  }
  if (cleanTarget === 'txt' && sourceDef.category === 'image' && sourceDef.targetFormats.includes('pdf')) {
    return ' For OCR text extraction from images, convert to "pdf" with options.ocrEnabled: true (or run an "ocr" task followed by "convert" to "txt").';
  }
  return '';
}

/** ISO base media `ftyp` box layout (ISO/IEC 14496-12 section 4.3): size, type, major brand, minor version, compatible brands. */
const FTYP_MAJOR_BRAND_OFFSET = 8;
const FTYP_COMPATIBLE_BRANDS_OFFSET = 16;
/** A size field of 1 puts a 64-bit largesize at offset 8, which shifts every following field by 8 bytes. */
const FTYP_LARGESIZE_FIELD_VALUE = 1;
const FTYP_LARGESIZE_OFFSET = 8;
const FTYP_LARGESIZE_HEADER_BYTES = 16;
/** The box type `ftyp` follows the 32-bit size field of the first box. */
const FTYP_BOX_TYPE = [0x66, 0x74, 0x79, 0x70];
const FTYP_TYPE_OFFSET = 4;
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46];
/** EBML header (Matroska, WebM). */
const EBML_MAGIC = [0x1a, 0x45, 0xdf, 0xa3];
const FTYP_LARGESIZE_MAJOR_BRAND_OFFSET = 16;
const FTYP_LARGESIZE_COMPATIBLE_BRANDS_OFFSET = 24;
const FTYP_BRAND_BYTES = 4;
/** An ftyp box lists a handful of brands; anything longer is not scanned further (same bound as the AVIF colour reader). */
const FTYP_MAX_SCANNED_BYTES = 256;
/** A box size of 0 extends the box to the end of the file. */
const BOX_SIZE_TO_END = 0;
/** AV1 image file format brands: still image and image sequence. */
const AVIF_BRANDS = new Set(['avif', 'avis']);
/** HEVC-coded HEIF brands (ISO/IEC 23008-12 Annex B): images, image sequences and their extended-range variants. */
const HEVC_IMAGE_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs']);
/** Codec-neutral HEIF structural brands (ISO/IEC 23008-12 section 10): image item (mif1, mif2), minimized image item (mif3), image sequence (msf1). */
const HEIF_STRUCTURAL_BRANDS = new Set(['mif1', 'mif2', 'mif3', 'msf1']);
/** AVC-coded HEIF brands (ISO/IEC 23008-12 Annex): image and image sequence. */
const AVC_IMAGE_BRANDS = new Set(['avci', 'avcs']);
/** File extensions that an AV1 image or a HEIF image may carry. */
const AVIF_EXTENSIONS = new Set(['avif']);
const HEIF_EXTENSIONS = new Set(['heic', 'heif']);

/** Reads the major and compatible brands of the `ftyp` box at the start of the buffer, bounded by the box, the buffer and the scan limit. */
function readFtypBrands(buf: Buffer): { major: string; compatible: string[] } {
  const declaredSize = buf.readUInt32BE(0);
  const hasLargesize = declaredSize === FTYP_LARGESIZE_FIELD_VALUE;
  let boxSize = declaredSize;
  if (hasLargesize && buf.length >= FTYP_LARGESIZE_HEADER_BYTES) {
    const largesize = buf.readBigUInt64BE(FTYP_LARGESIZE_OFFSET);
    boxSize = largesize > BigInt(buf.length) ? buf.length : Number(largesize);
  } else if (hasLargesize) {
    boxSize = buf.length;
  }
  const majorOffset = hasLargesize ? FTYP_LARGESIZE_MAJOR_BRAND_OFFSET : FTYP_MAJOR_BRAND_OFFSET;
  const firstCompatibleOffset = hasLargesize ? FTYP_LARGESIZE_COMPATIBLE_BRANDS_OFFSET : FTYP_COMPATIBLE_BRANDS_OFFSET;
  if (buf.length < majorOffset + FTYP_BRAND_BYTES) return { major: '', compatible: [] };

  const major = buf.toString('ascii', majorOffset, majorOffset + FTYP_BRAND_BYTES);
  const boxEnd = boxSize === BOX_SIZE_TO_END ? buf.length : Math.min(boxSize, buf.length);
  const scanEnd = Math.min(boxEnd, FTYP_MAX_SCANNED_BYTES);
  const compatible: string[] = [];
  for (let offset = firstCompatibleOffset; offset + FTYP_BRAND_BYTES <= scanEnd; offset += FTYP_BRAND_BYTES) {
    compatible.push(buf.toString('ascii', offset, offset + FTYP_BRAND_BYTES));
  }
  return { major, compatible };
}

/**
 * Classifies an ISO base media file by its brands. An audio major brand is audio, an AV1 or HEVC image major brand
 * is that image. Only a codec-neutral HEIF major brand (mif1, msf1) defers to the compatible brands: an AV1 image
 * brand, then an HEVC image brand, else a plain HEIF image. Every other major brand is video, whatever it is
 * compatible with.
 */
function sniffIsoBaseMediaBrands(buf: Buffer): string {
  const { major, compatible } = readFtypBrands(buf);
  if (major.startsWith('M4A') || major.startsWith('M4B')) return 'audio/mp4';
  if (AVIF_BRANDS.has(major)) return 'image/avif';
  if (HEVC_IMAGE_BRANDS.has(major)) return 'image/heic';
  if (AVC_IMAGE_BRANDS.has(major)) return 'image/heif';
  if (HEIF_STRUCTURAL_BRANDS.has(major)) {
    if (compatible.some((brand) => AVIF_BRANDS.has(brand))) return 'image/avif';
    if (compatible.some((brand) => HEVC_IMAGE_BRANDS.has(brand))) return 'image/heic';
    return 'image/heif';
  }
  return 'video/mp4';
}

/**
 * Authentic initial-byte MIME magic sniffing for common binary formats.
 * Analyzes magic byte signatures to detect format families accurately,
 * preventing extension spoofing and ensuring fail-closed input verification.
 */
export function sniffMimeTypeFromMagicBytes(buffer: Buffer | Uint8Array): string | undefined {
  if (!buffer || buffer.length < 2) return undefined;
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);

  const fixed = sniffFixedSignature(buf);
  if (fixed) return fixed;

  // BMP (BM)
  if (buf.length >= 14 && buf[0] === 0x42 && buf[1] === 0x4d) {
    const reserved = buf.readUInt32LE(6);
    if (reserved === 0) return 'image/bmp';
  }

  // RIFF containers (WEBP, WAVE, AVI)
  if (buf.length >= 12 && startsWithBytes(buf, RIFF_MAGIC)) {
    const riffType = buf.toString('ascii', 8, 12);
    if (riffType === 'WEBP') return 'image/webp';
    if (riffType === 'WAVE') return 'audio/wav';
    if (riffType === 'AVI ') return 'video/x-msvideo';
  }

  // ZIP and Office Open Packaging Convention containers (PK\x03\x04, PK\x05\x06, PK\x07\x08)
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    if (
      (buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf[2] === 0x05 && buf[3] === 0x06) ||
      (buf[2] === 0x07 && buf[3] === 0x08)
    ) {
      return sniffZipPackage(buf);
    }
  }

  // Compound File Binary Format (CFBF / OLE2)
  if (startsWithBytes(buf, CFBF_MAGIC)) {
    const scanLimit = Math.min(buf.length, 4096);
    const headerSnippet = buf.toString('latin1', 0, scanLimit);
    if (headerSnippet.includes('HWP Document File')) return 'application/x-hwp';
    if (headerSnippet.includes('Workbook') || headerSnippet.includes('Book')) return 'application/vnd.ms-excel';
    if (headerSnippet.includes('WordDocument')) return 'application/msword';
    if (headerSnippet.includes('PowerPoint Document')) return 'application/vnd.ms-powerpoint';
    return 'application/x-cfbf';
  }

  // Audio: AAC & MP3
  // AAC ADTS: sync word 0xFFF (12 bits) or 0xFF followed by (buf[1] & 0xF6 === 0xF0)
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) {
    return 'audio/aac';
  }
  // ADTS or FLAC stream behind a leading ID3v2 tag (the tag header is identical to MP3 ID3v2).
  if (sniffAacContainer(buf)) return 'audio/aac';
  if (sniffFlacContainer(buf)) return 'audio/flac';
  // MP3: ID3 header or sync word FF FB/F3/F2 (with valid layer != 00)
  if (startsWithBytes(buf, ID3_MAGIC)) {
    return 'audio/mpeg';
  }
  if (isMpegAudioSync(buf)) {
    return 'audio/mpeg';
  }

  // ISO base media (ftyp): AVIF / HEIF images, MP4 / MOV / M4A
  if (buf.length >= 12 && startsWithBytes(buf, FTYP_BOX_TYPE, FTYP_TYPE_OFFSET)) {
    return sniffIsoBaseMediaBrands(buf);
  }

  // Fonts
  if (buf.length >= 4) {
    const tag = buf.toString('ascii', 0, 4);
    if (tag === 'wOFF') return 'font/woff';
    if (tag === 'wOF2') return 'font/woff2';
    if (tag === 'OTTO') return 'font/otf';
    if (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) return 'font/ttf';
    if (tag === 'true') return 'font/ttf';
  }

  // STEP (ISO-10303-21;)
  if (buf.length >= 12 && buf.toString('ascii', 0, 12) === 'ISO-10303-21') {
    return 'model/step';
  }

  // Matroska / WebM (EBML: 1A 45 DF A3)
  if (startsWithBytes(buf, EBML_MAGIC)) {
    const scanLimit = Math.min(buf.length, 4096);
    const headerSnippet = buf.toString('latin1', 0, scanLimit);
    if (headerSnippet.includes('webm')) return 'video/webm';
    if (headerSnippet.includes('mka')) return 'audio/x-matroska';
    return 'video/x-matroska';
  }

  return undefined;
}

// ZIP packages: Office Open XML (macro-enabled and template variants included), OpenDocument and its
// OpenOffice 1.x predecessors, iWork, Open XPS, comic and Java archives, and the Kingsoft OOXML workbook.
const ZIP_EXTENSIONS: ReadonlySet<string> = new Set([
  'zip', 'docx', 'xlsx', 'pptx', 'epub', 'odt', 'ods', 'odp', 'hwpx',
  'dotx', 'xltx', 'potx', 'cbz', 'cbc', 'htmlz', 'txtz', 'jar', 'odg', 'odd', 'key',
  'docm', 'dotm', 'xlsm', 'xltm', 'pptm', 'potm', 'ppsx', 'ppsm', 'ott', 'ots', 'otp',
  'sxw', 'sxi', 'sxd', 'xps', 'oxps', 'pages', 'numbers', 'ibooks', 'war', 'ear', 'et', 'wps', 'dps',
]);
// OLE2 compound files: Office 97-2003 documents and templates, Hangul 5.0, Outlook messages, Visio 2003,
// Publisher, and the Kingsoft binary formats.
const CFBF_EXTENSIONS: ReadonlySet<string> = new Set([
  'doc', 'dot', 'xls', 'xlt', 'ppt', 'pot', 'pps', 'hwp', 'cfbf', 'msg', 'vsd', 'pub', 'et', 'wps', 'dps',
  ...COMPOUND_FILE_ONLY_EXTENSIONS,
]);
const PDF_EXTENSIONS: ReadonlySet<string> = new Set(['pdf', 'ai']);
const PNG_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'apng']);
const JPEG_EXTENSIONS: ReadonlySet<string> = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'raw', 'ultrahdr']);
const GIF_EXTENSIONS: ReadonlySet<string> = new Set(['gif']);
const TIFF_EXTENSIONS: ReadonlySet<string> = new Set(['tif', 'tiff', 'dng', 'cr2', 'nef', 'arw', '3fr', 'dcr', 'erf', 'mos', 'pef']);
const WEBP_EXTENSIONS: ReadonlySet<string> = new Set(['webp']);
const BMP_EXTENSIONS: ReadonlySet<string> = new Set(['bmp', 'dib']);
const MP3_EXTENSIONS: ReadonlySet<string> = new Set(['mp3']);
const AAC_EXTENSIONS: ReadonlySet<string> = new Set(['aac', 'adts', 'm4a']);
// Names of a raw AAC file: it may also be an M4A file, or open with an ID3v2 tag so large (cover art) that its frames lie past the header window.
const ADTS_FILE_EXTENSIONS: ReadonlySet<string> = new Set(['aac', 'adts']);
const WAV_EXTENSIONS: ReadonlySet<string> = new Set(['wav']);
const FLAC_EXTENSIONS: ReadonlySet<string> = new Set(['flac']);
const OGG_EXTENSIONS: ReadonlySet<string> = new Set(['ogg', 'oga', 'ogv', 'opus', 'spx']);
const MP4_EXTENSIONS: ReadonlySet<string> = new Set(['mp4', 'm4a', 'm4b', 'm4v', 'mov', '3gp', '3gpp', '3g2', 'f4v', 'cr3']);
const MKV_EXTENSIONS: ReadonlySet<string> = new Set(['mkv', 'mk3d', 'mka', 'mks']);
const WEBM_EXTENSIONS: ReadonlySet<string> = new Set(['webm', 'weba']);
// DivX and Xvid files are AVI (RIFF "AVI ") files whose video stream uses that MPEG-4 codec.
const AVI_EXTENSIONS: ReadonlySet<string> = new Set(['avi', 'divx', 'xvid']);
const SEVEN_ZIP_EXTENSIONS: ReadonlySet<string> = new Set(['7z', 'cb7']);
const BZIP_EXTENSIONS: ReadonlySet<string> = new Set(['bz2', 'bz', 'tbz', 'tbz2', 'tar.bz2', 'tar.bz']);
const ZSTD_EXTENSIONS: ReadonlySet<string> = new Set(['zst', 'zstd', 'tar.zst']);
const RAR_EXTENSIONS: ReadonlySet<string> = new Set(['rar', 'cbr']);

const STRICT_SNIFFED_ONLY_EXTENSIONS: ReadonlySet<string> = new Set([
  ...PNG_EXTENSIONS, ...GIF_EXTENSIONS, ...WEBP_EXTENSIONS, ...BMP_EXTENSIONS, ...AVIF_EXTENSIONS, ...HEIF_EXTENSIONS,
  ...TIFF_EXTENSIONS, 'jpg', 'jpeg', 'jpe', 'jfif', 'ultrahdr', 'ai', 'parquet', 'woff', 'woff2', 'otf', 'ttf',
  ...ZIP_EXTENSIONS, ...CFBF_EXTENSIONS, ...SEVEN_ZIP_EXTENSIONS, ...GZIP_EXTENSIONS, ...BZIP_EXTENSIONS, ...ZSTD_EXTENSIONS,
  ...RAR_EXTENSIONS, ...WAV_EXTENSIONS, ...FLAC_EXTENSIONS, ...OGG_EXTENSIONS,
  ...MP3_EXTENSIONS, ...MKV_EXTENSIONS, ...WEBM_EXTENSIONS,
]);

/** The MIME type a ZIP package sniffs as for the extensions of its own kind (a package that sniffs as plain ZIP is accepted under each of them). */
const ZIP_PACKAGE_MIME_OF_EXTENSION: Readonly<Record<string, string>> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  dotx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xltx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  potx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  epub: 'application/epub+zip',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  hwpx: 'application/hwp+zip',
};

/**
 * Verifies whether the buffer's initial magic bytes are compatible with the declared format.
 * Rejects spoofed files (e.g. PDF masquerading as PNG, or PNG masquerading as DOCX) fail-closed.
 */
export function isFormatCompatibleWithMagicBytes(
  buffer: Buffer | Uint8Array,
  declaredExtensionOrFormatId: string
): boolean {
  if (!buffer || buffer.length === 0) return true;
  const cleanExt = signatureFormatOf(declaredExtensionOrFormatId);
  const sniffed = sniffMimeTypeFromMagicBytes(buffer);

  // Reject executable binaries immediately (Security Gate)
  if (sniffed === 'application/x-elf' || sniffed === 'application/x-dosexec') {
    return false;
  }

  const ownSignature = ownSignatureVerdict(cleanExt, buffer, sniffed);
  if (ownSignature !== undefined) return ownSignature;

  // A format that exists only as a compound file or as a gzip member of XML has no other signature to fall back on.
  if (lacksOwnSignature(cleanExt, sniffed)) return false;

  if (!sniffed) {
    if (refusedWithoutSignature(cleanExt, buffer) || STRICT_SNIFFED_ONLY_EXTENSIONS.has(cleanExt)) {
      return false;
    }
    return true;
  }

  if (sniffed === 'application/pdf') return PDF_EXTENSIONS.has(cleanExt);
  if (sniffed === 'image/png') return PNG_EXTENSIONS.has(cleanExt);
  if (sniffed === 'image/jpeg') return JPEG_EXTENSIONS.has(cleanExt);
  if (sniffed === 'image/gif') return GIF_EXTENSIONS.has(cleanExt);
  if (sniffed === 'image/tiff') return TIFF_EXTENSIONS.has(cleanExt);
  if (sniffed === 'image/webp') return WEBP_EXTENSIONS.has(cleanExt);
  if (sniffed === 'image/bmp') return BMP_EXTENSIONS.has(cleanExt);

  if (
    sniffed === 'application/zip' ||
    sniffed === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    sniffed === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    sniffed === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    sniffed === 'application/epub+zip' ||
    sniffed === 'application/vnd.oasis.opendocument.text' ||
    sniffed === 'application/vnd.oasis.opendocument.spreadsheet' ||
    sniffed === 'application/vnd.oasis.opendocument.presentation' ||
    sniffed === 'application/hwp+zip'
  ) {
    if (Object.hasOwn(ZIP_PACKAGE_MIME_OF_EXTENSION, cleanExt)) return sniffed === ZIP_PACKAGE_MIME_OF_EXTENSION[cleanExt] || sniffed === 'application/zip';
    return ZIP_EXTENSIONS.has(cleanExt) || (cleanExt === 'oeb' && sniffed === 'application/zip');
  }

  if (
    sniffed === 'application/x-cfbf' ||
    sniffed === 'application/x-hwp' ||
    sniffed === 'application/msword' ||
    sniffed === 'application/vnd.ms-excel' ||
    sniffed === 'application/vnd.ms-powerpoint'
  ) {
    return CFBF_EXTENSIONS.has(cleanExt);
  }

  if (sniffed === 'audio/mpeg') {
    const payload = id3v2Payload(buffer);
    return (
      MP3_EXTENSIONS.has(cleanExt) ||
      (ADTS_FILE_EXTENSIONS.has(cleanExt) && payload === 'beyond-window') ||
      (FLAC_EXTENSIONS.has(cleanExt) && (payload === 'beyond-window' || payload === 'flac-partial'))
    );
  }
  if (sniffed === 'audio/aac') return AAC_EXTENSIONS.has(cleanExt);
  if (sniffed === 'audio/wav') return WAV_EXTENSIONS.has(cleanExt);
  if (sniffed === 'audio/flac') return FLAC_EXTENSIONS.has(cleanExt);
  if (sniffed === 'audio/ogg') return OGG_EXTENSIONS.has(cleanExt);
  // An audio ISO base media file (M4A, M4B) is AAC in an MP4 box structure, which is also saved as `.aac`.
  if (sniffed === 'audio/mp4') return MP4_EXTENSIONS.has(cleanExt) || ADTS_FILE_EXTENSIONS.has(cleanExt);
  if (sniffed === 'video/mp4') return MP4_EXTENSIONS.has(cleanExt);
  if (sniffed === 'image/avif') return AVIF_EXTENSIONS.has(cleanExt);
  if (sniffed === 'image/heic' || sniffed === 'image/heif') return HEIF_EXTENSIONS.has(cleanExt);
  if (sniffed === 'video/webm') return WEBM_EXTENSIONS.has(cleanExt) || cleanExt === 'mkv';
  if (sniffed === 'video/x-matroska') return MKV_EXTENSIONS.has(cleanExt) || cleanExt === 'webm';
  if (sniffed === 'audio/x-matroska') return cleanExt === 'mka' || MKV_EXTENSIONS.has(cleanExt);
  if (sniffed === 'video/x-msvideo') return AVI_EXTENSIONS.has(cleanExt);
  if (sniffed === 'application/x-7z-compressed') return SEVEN_ZIP_EXTENSIONS.has(cleanExt);
  if (sniffed === 'application/gzip') return isGzipFamilyCompatible(cleanExt, buffer);
  if (sniffed === 'application/x-bzip2') return BZIP_EXTENSIONS.has(cleanExt);
  if (sniffed === 'application/zstd') return ZSTD_EXTENSIONS.has(cleanExt);
  if (sniffed === 'application/vnd.rar') return RAR_EXTENSIONS.has(cleanExt);
  if (sniffed === 'application/postscript') return isPostScriptCompatible(cleanExt, buffer);
  if (sniffed === 'model/step') return cleanExt === 'step' || cleanExt === 'stp';
  if (sniffed === 'application/vnd.apache.parquet') return cleanExt === 'parquet';

  return false;
}

/**
 * Custom error thrown when input file extension or declared format mismatches initial magic bytes.
 */
export { FileExtensionSpoofError };

/**
 * Asserts fail-closed that the buffer's initial magic bytes match the declared format.
 * Throws FileExtensionSpoofError if the file extension is spoofed.
 */
export function assertNotSpoofedFile(
  buffer: Buffer | Uint8Array,
  declaredExtensionOrFormatId: string,
  filename?: string
): void {
  const nameStr = filename ? ` for file "${filename}"` : '';
  if (!buffer || buffer.length === 0) {
    const cleanExt = (declaredExtensionOrFormatId || '').toLowerCase().replace(/^\./, '').trim();
    throw new FileExtensionSpoofError(
      `File spoofing rejected${nameStr}: payload is empty (0 bytes), incompatible with declared format ".${cleanExt}". Operation failed closed.`
    );
  }
  const isCompatible = isFormatCompatibleWithMagicBytes(buffer, declaredExtensionOrFormatId);
  if (!isCompatible) {
    const sniffed = sniffMimeTypeFromMagicBytes(buffer) ?? 'unknown/corrupted';
    const cleanExt = declaredExtensionOrFormatId.toLowerCase().replace(/^\./, '').trim();
    throw new FileExtensionSpoofError(
      `File spoofing rejected${nameStr}: initial magic bytes indicate MIME type "${sniffed}", which is incompatible with declared format ".${cleanExt}". Operation failed closed.`
    );
  }
}

