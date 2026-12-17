/**
 * 100개 대표 AI 웹 서비스 카탈로그 (무료 그림·영상 생성 포함, 7가지 업무 모드 프리셋 & 일괄 테스트용)
 */
import type { OrchestrationMode, SiteAdapterConfig, WorkMode } from './types';

export type AiCategory =
  | 'chat'
  | 'coding'
  | 'research'
  | 'writing'
  | 'image'
  | 'video_audio'
  | 'agent';

export type FreeTierLevel = 'free' | 'freemium' | 'paid';

export const AI_CATEGORY_LABELS: Record<AiCategory, string> = {
  chat: '범용 챗봇',
  coding: '코딩 · 개발',
  research: '리서치 · 검색',
  writing: '글쓰기 · 번역',
  image: '그림 · 디자인',
  video_audio: '동영상 · 오디오',
  agent: '에이전트 · 자동화',
};

export const FREE_TIER_LABELS: Record<FreeTierLevel, string> = {
  free: '무료 제공',
  freemium: '무료 크레딧',
  paid: '유료 중심',
};

export interface AiCatalogSite {
  rank: number;
  id: string;
  name: string;
  url: string;
  category: AiCategory;
  freeTier: FreeTierLevel;
  freeNote: string;
  skills: string[];
  description: string;
}

export const AI_SITES_100: AiCatalogSite[] = [
  // 1. 범용 챗봇 (26)
  { rank: 1, id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/', category: 'chat', freeTier: 'freemium', freeNote: '무료 플랜 제공', skills: ['planning', 'coding', 'general'], description: 'OpenAI 대표 범용 멀티모달 AI' },
  { rank: 2, id: 'claude', name: 'Claude', url: 'https://claude.ai/new', category: 'chat', freeTier: 'freemium', freeNote: '무료 일일 한도', skills: ['architecture', 'coding', 'writing'], description: 'Anthropic 장문 분석·코드 특화 AI' },
  { rank: 3, id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', category: 'chat', freeTier: 'free', freeNote: '무료 기본 제공', skills: ['planning', 'analysis', 'research'], description: 'Google 멀티모달·워크스페이스 AI' },
  { rank: 4, id: 'perplexity', name: 'Perplexity', url: 'https://www.perplexity.ai/', category: 'chat', freeTier: 'freemium', freeNote: '무료 검색 무제한', skills: ['research', 'analysis'], description: '실시간 출처 기반 AI 검색 엔진' },
  { rank: 5, id: 'grok', name: 'Grok', url: 'https://grok.com/', category: 'chat', freeTier: 'freemium', freeNote: '무료 사용 지원', skills: ['research', 'review', 'general'], description: 'xAI 실시간 트렌드·추론 AI' },
  { rank: 6, id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/', category: 'chat', freeTier: 'free', freeNote: '무료 추론·코딩', skills: ['coding', 'architecture', 'analysis'], description: '고성능 오픈웨이트 추론·코딩 AI' },
  { rank: 7, id: 'copilot', name: 'Microsoft Copilot', url: 'https://copilot.microsoft.com/', category: 'chat', freeTier: 'free', freeNote: '무료 대화·이미지', skills: ['writing', 'translation', 'general'], description: 'Microsoft 웹·오피스 통합 AI' },
  { rank: 8, id: 'mistral', name: 'Mistral Le Chat', url: 'https://chat.mistral.ai/chat', category: 'chat', freeTier: 'free', freeNote: '무료 고속 챗', skills: ['coding', 'qa', 'translation'], description: 'Mistral 고속 다국어·코드 챗봇' },
  { rank: 9, id: 'poe', name: 'Poe', url: 'https://poe.com/', category: 'chat', freeTier: 'freemium', freeNote: '매일 무료 포인트', skills: ['general', 'review'], description: '다중 AI 모델 통합 챗 허브' },
  { rank: 10, id: 'you_com', name: 'You.com', url: 'https://you.com/', category: 'chat', freeTier: 'freemium', freeNote: '무료 AI 검색', skills: ['research', 'general'], description: '웹 검색·커스텀 에이전트 AI' },
  { rank: 11, id: 'meta_ai', name: 'Meta AI', url: 'https://www.meta.ai/', category: 'chat', freeTier: 'free', freeNote: '무료 대화·이미지', skills: ['general', 'writing'], description: 'Llama 기반 Meta 대화형 AI' },
  { rank: 12, id: 'pi_ai', name: 'Pi', url: 'https://pi.ai/', category: 'chat', freeTier: 'free', freeNote: '완전 무료', skills: ['writing', 'general'], description: 'Inflection 대화 중심 어시스턴트' },
  { rank: 13, id: 'duck_ai', name: 'DuckDuckGo AI', url: 'https://duck.ai/', category: 'chat', freeTier: 'free', freeNote: '로그인 없이 무료', skills: ['general', 'research'], description: '프라이버시 익명 멀티 모델 챗' },
  { rank: 14, id: 'huggingchat', name: 'HuggingChat', url: 'https://huggingface.co/chat/', category: 'chat', freeTier: 'free', freeNote: '오픈소스 무료', skills: ['coding', 'general'], description: 'Hugging Face 오픈소스 모델 챗' },
  { rank: 15, id: 'qwen_chat', name: 'Qwen Chat', url: 'https://chat.qwen.ai/', category: 'chat', freeTier: 'free', freeNote: '무료 멀티모달·영상', skills: ['coding', 'analysis', 'translation'], description: 'Alibaba Qwen 멀티모달 챗' },
  { rank: 16, id: 'kimi_ai', name: 'Kimi', url: 'https://kimi.moonshot.cn/', category: 'chat', freeTier: 'free', freeNote: '무료 초장문 분석', skills: ['analysis', 'research'], description: '초장문 문서 해석 특화 AI' },
  { rank: 17, id: 'character_ai', name: 'Character.ai', url: 'https://character.ai/', category: 'chat', freeTier: 'freemium', freeNote: '무료 대화 지원', skills: ['writing', 'general'], description: '페르소나 롤플레이 대화 플랫폼' },
  { rank: 18, id: 'cohere_coral', name: 'Cohere Coral', url: 'https://coral.cohere.com/', category: 'chat', freeTier: 'freemium', freeNote: '무료 체험 지원', skills: ['research', 'writing'], description: '기업용 RAG·문서 분석 AI' },
  { rank: 19, id: 'groq_chat', name: 'GroqChat', url: 'https://chat.groq.com/', category: 'chat', freeTier: 'free', freeNote: '무료 초고속 추론', skills: ['coding', 'general'], description: 'LPU 초고속 추론 챗 인터페이스' },
  { rank: 20, id: 'openrouter_chat', name: 'OpenRouter Chat', url: 'https://openrouter.ai/chat', category: 'chat', freeTier: 'freemium', freeNote: '무료 모델 다수 제공', skills: ['general', 'review'], description: '멀티 모델 비교 라우팅 챗' },
  { rank: 21, id: 'phind', name: 'Phind', url: 'https://www.phind.com/', category: 'chat', freeTier: 'freemium', freeNote: '무료 개발자 검색', skills: ['coding', 'research'], description: '개발자 특화 AI 검색·답변' },
  { rank: 22, id: 'andi_search', name: 'Andi Search', url: 'https://andisearch.com/', category: 'chat', freeTier: 'free', freeNote: '로그인 없이 무료', skills: ['research', 'general'], description: '대화형 AI 시각 검색 도우미' },
  { rank: 23, id: 'komo_ai', name: 'Komo AI', url: 'https://komo.ai/', category: 'chat', freeTier: 'free', freeNote: '무료 탐색 검색', skills: ['research', 'general'], description: '빠른 주제 탐색형 AI 검색' },
  { rank: 24, id: 'brave_leo', name: 'Brave Search AI', url: 'https://search.brave.com/', category: 'chat', freeTier: 'free', freeNote: '무료 AI 요약 검색', skills: ['research', 'general'], description: '독립 인덱스 기반 프라이버시 AI 검색' },
  { rank: 25, id: 'notebooklm', name: 'NotebookLM', url: 'https://notebooklm.google.com/', category: 'chat', freeTier: 'free', freeNote: 'Google 무료 제공', skills: ['research', 'analysis', 'writing'], description: 'Google 문서 기반 리서치 노트북 AI' },
  { rank: 26, id: 'google_aistudio', name: 'Google AI Studio', url: 'https://aistudio.google.com/', category: 'chat', freeTier: 'free', freeNote: '무료 개발 워크벤치', skills: ['architecture', 'coding', 'analysis'], description: 'Gemini 개발자 프롬프트 워크벤치' },

  // 2. 코딩 · 개발 (18)
  { rank: 27, id: 'github_copilot', name: 'GitHub Copilot', url: 'https://github.com/features/copilot', category: 'coding', freeTier: 'freemium', freeNote: '무료 티어 제공', skills: ['coding', 'review', 'qa'], description: 'GitHub 통합 AI 코딩 페어' },
  { rank: 28, id: 'cursor', name: 'Cursor', url: 'https://www.cursor.com/', category: 'coding', freeTier: 'freemium', freeNote: '무료 Hobby 플랜', skills: ['coding', 'architecture'], description: 'AI 네이티브 코드 에디터' },
  { rank: 29, id: 'windsurf', name: 'Windsurf', url: 'https://windsurf.com/', category: 'coding', freeTier: 'freemium', freeNote: '무료 크레딧 제공', skills: ['coding', 'architecture'], description: '에이전트 기반 AI IDE' },
  { rank: 30, id: 'vercel_v0', name: 'v0 by Vercel', url: 'https://v0.dev/', category: 'coding', freeTier: 'freemium', freeNote: '월간 무료 크레딧', skills: ['coding', 'architecture'], description: '프론트엔드 UI 자동 생성 AI' },
  { rank: 31, id: 'bolt_new', name: 'Bolt.new', url: 'https://bolt.new/', category: 'coding', freeTier: 'freemium', freeNote: '일일 무료 토큰', skills: ['coding', 'planning'], description: '브라우저 풀스택 웹앱 빌더' },
  { rank: 32, id: 'lovable', name: 'Lovable', url: 'https://lovable.dev/', category: 'coding', freeTier: 'freemium', freeNote: '일일 무료 메시지', skills: ['coding', 'planning'], description: '프롬프트 기반 웹앱 생성 플랫폼' },
  { rank: 33, id: 'replit', name: 'Replit Agent', url: 'https://replit.com/', category: 'coding', freeTier: 'freemium', freeNote: '무료 스타터 플랜', skills: ['coding', 'qa'], description: '클라우드 개발·배포 에이전트' },
  { rank: 34, id: 'devin', name: 'Devin', url: 'https://cognition.ai/', category: 'coding', freeTier: 'paid', freeNote: '유료 플랜', skills: ['coding', 'architecture', 'qa'], description: '자율 소프트웨어 엔지니어링 에이전트' },
  { rank: 35, id: 'sourcegraph_cody', name: 'Sourcegraph Cody', url: 'https://sourcegraph.com/cody', category: 'coding', freeTier: 'freemium', freeNote: '개인 무료 플랜', skills: ['coding', 'review'], description: '대규모 코드베이스 컨텍스트 AI' },
  { rank: 36, id: 'tabnine', name: 'Tabnine', url: 'https://www.tabnine.com/', category: 'coding', freeTier: 'freemium', freeNote: '기본 무료 제공', skills: ['coding', 'qa'], description: '보안 중심 엔터프라이즈 코드 AI' },
  { rank: 37, id: 'amazon_q', name: 'Amazon Q Developer', url: 'https://aws.amazon.com/q/developer/', category: 'coding', freeTier: 'freemium', freeNote: '개인 무료 티어', skills: ['coding', 'architecture'], description: 'AWS 클라우드 개발·운영 AI' },
  { rank: 38, id: 'blackbox_ai', name: 'Blackbox AI', url: 'https://www.blackbox.ai/', category: 'coding', freeTier: 'free', freeNote: '로그인 없이 무료', skills: ['coding', 'general'], description: '실시간 코드 검색·생성 AI' },
  { rank: 39, id: 'pieces', name: 'Pieces', url: 'https://pieces.app/', category: 'coding', freeTier: 'free', freeNote: '개인 무료 제공', skills: ['coding', 'planning'], description: '개발자 워크플로우 메모리 AI' },
  { rank: 40, id: 'continue_dev', name: 'Continue', url: 'https://www.continue.dev/', category: 'coding', freeTier: 'free', freeNote: '오픈소스 무료', skills: ['coding', 'review'], description: '오픈소스 IDE AI 어시스턴트' },
  { rank: 41, id: 'gitlab_duo', name: 'GitLab Duo', url: 'https://about.gitlab.com/gitlab-duo/', category: 'coding', freeTier: 'paid', freeNote: '체험판 제공', skills: ['coding', 'review', 'qa'], description: 'DevSecOps 전 주기 AI 지원' },
  { rank: 42, id: 'augment_code', name: 'Augment Code', url: 'https://www.augmentcode.com/', category: 'coding', freeTier: 'freemium', freeNote: '커뮤니티 무료', skills: ['coding', 'architecture'], description: '엔터프라이즈 코드 이해·리팩토링 AI' },
  { rank: 43, id: 'qodo', name: 'Qodo', url: 'https://www.qodo.ai/', category: 'coding', freeTier: 'freemium', freeNote: '개발자 무료 플랜', skills: ['qa', 'review', 'coding'], description: '코드 무결성·테스트 자동화 AI' },
  { rank: 44, id: 'coderabbit', name: 'CodeRabbit', url: 'https://www.coderabbit.ai/', category: 'coding', freeTier: 'freemium', freeNote: '오픈소스 무료 리뷰', skills: ['review', 'qa'], description: 'PR 자동 코드 리뷰 AI' },

  // 3. 리서치 · 학술 · 검색 (12)
  { rank: 45, id: 'consensus', name: 'Consensus', url: 'https://consensus.app/', category: 'research', freeTier: 'freemium', freeNote: '무료 논문 검색', skills: ['research', 'analysis'], description: '학술 논문 근거 기반 AI 검색' },
  { rank: 46, id: 'elicit', name: 'Elicit', url: 'https://elicit.com/', category: 'research', freeTier: 'freemium', freeNote: '무료 크레딧 제공', skills: ['research', 'analysis'], description: '체계적 문헌 고찰·데이터 추출 AI' },
  { rank: 47, id: 'scite', name: 'Scite', url: 'https://scite.ai/', category: 'research', freeTier: 'freemium', freeNote: '무료 체험 제공', skills: ['research', 'review'], description: '스마트 인용 검증 학술 AI' },
  { rank: 48, id: 'semantic_scholar', name: 'Semantic Scholar', url: 'https://www.semanticscholar.org/', category: 'research', freeTier: 'free', freeNote: '완전 무료', skills: ['research', 'analysis'], description: 'AI2 과학 논문 검색·요약 엔진' },
  { rank: 49, id: 'connected_papers', name: 'Connected Papers', url: 'https://www.connectedpapers.com/', category: 'research', freeTier: 'freemium', freeNote: '월 5회 무료 그래프', skills: ['research'], description: '유사 논문 관계 그래프 탐색' },
  { rank: 50, id: 'litmaps', name: 'Litmaps', url: 'https://www.litmaps.com/', category: 'research', freeTier: 'freemium', freeNote: '무료 기본 플랜', skills: ['research'], description: '문헌 인용 네트워크 매핑 도구' },
  { rank: 51, id: 'scispace', name: 'SciSpace', url: 'https://typeset.io/', category: 'research', freeTier: 'freemium', freeNote: '무료 PDF 해설', skills: ['research', 'writing'], description: 'PDF 논문 해설·코파일럿 AI' },
  { rank: 52, id: 'scholarcy', name: 'Scholarcy', url: 'https://www.scholarcy.com/', category: 'research', freeTier: 'freemium', freeNote: '일일 무료 요약', skills: ['research', 'writing'], description: '논문 핵심 플래시카드 자동 요약' },
  { rank: 53, id: 'researchrabbit', name: 'ResearchRabbit', url: 'https://www.researchrabbit.ai/', category: 'research', freeTier: 'free', freeNote: '연구자 완전 무료', skills: ['research'], description: '연관 논문 자동 추천 리서치 맵' },
  { rank: 54, id: 'explainpaper', name: 'Explainpaper', url: 'https://www.explainpaper.com/', category: 'research', freeTier: 'freemium', freeNote: '기본 무료 해설', skills: ['research', 'translation'], description: '어려운 논문 문장 하이라이트 해설' },
  { rank: 55, id: 'exa_ai', name: 'Exa', url: 'https://exa.ai/', category: 'research', freeTier: 'freemium', freeNote: '무료 웹 탐색 제공', skills: ['research', 'analysis'], description: '시맨틱 뉴럴 웹 검색 엔진' },
  { rank: 56, id: 'tavily', name: 'Tavily', url: 'https://tavily.com/', category: 'research', freeTier: 'freemium', freeNote: '월 1,000건 무료', skills: ['research', 'analysis'], description: 'AI 에이전트용 실시간 리서치 검색' },

  // 4. 글쓰기 · 번역 · 문서 (10)
  { rank: 57, id: 'deepl', name: 'DeepL', url: 'https://www.deepl.com/', category: 'writing', freeTier: 'free', freeNote: '무료 고정밀 번역', skills: ['translation', 'writing'], description: '고정밀 다국어 신경망 번역·교정' },
  { rank: 58, id: 'notion_ai', name: 'Notion AI', url: 'https://www.notion.so/product/ai', category: 'writing', freeTier: 'freemium', freeNote: '무료 체험 지원', skills: ['writing', 'planning'], description: '워크스페이스 지식·문서 작성 AI' },
  { rank: 59, id: 'jasper', name: 'Jasper', url: 'https://www.jasper.ai/', category: 'writing', freeTier: 'paid', freeNote: '7일 무료 체험', skills: ['writing', 'planning'], description: '마케팅·브랜드 카피라이팅 AI' },
  { rank: 60, id: 'copy_ai', name: 'Copy.ai', url: 'https://www.copy.ai/', category: 'writing', freeTier: 'freemium', freeNote: '무료 단어 한도', skills: ['writing', 'planning'], description: 'GTM 콘텐츠·영업 워크플로우 AI' },
  { rank: 61, id: 'writesonic', name: 'Writesonic', url: 'https://writesonic.com/', category: 'writing', freeTier: 'freemium', freeNote: '무료 크레딧 제공', skills: ['writing', 'research'], description: 'SEO 아티클·마케팅 글쓰기 AI' },
  { rank: 62, id: 'grammarly', name: 'Grammarly', url: 'https://www.grammarly.com/', category: 'writing', freeTier: 'freemium', freeNote: '기본 문법 무료', skills: ['writing', 'review'], description: '영문 문법·어조 실시간 교정 AI' },
  { rank: 63, id: 'quillbot', name: 'QuillBot', url: 'https://quillbot.com/', category: 'writing', freeTier: 'freemium', freeNote: '무료 재작성·요약', skills: ['writing', 'translation'], description: '패러프레이징·요약·문법 검사 AI' },
  { rank: 64, id: 'wordtune', name: 'Wordtune', url: 'https://www.wordtune.com/', category: 'writing', freeTier: 'freemium', freeNote: '일일 무료 교정', skills: ['writing', 'review'], description: '문장 재구성·명확화 도우미' },
  { rank: 65, id: 'wrtn', name: '뤼튼 (Wrtn)', url: 'https://wrtn.ai/', category: 'writing', freeTier: 'free', freeNote: '한국어 무료 AI', skills: ['writing', 'general'], description: '한국어 특화 멀티 모델 AI 포털' },
  { rank: 66, id: 'clova_x', name: 'CLOVA X', url: 'https://clova-x.naver.com/', category: 'writing', freeTier: 'free', freeNote: '네이버 무료 제공', skills: ['writing', 'translation', 'general'], description: '네이버 하이퍼클로바X 한국어 AI' },

  // 5. 그림 · 디자인 — 무료 제공 최강 사이트 포함 (14)
  { rank: 67, id: 'bing_image_creator', name: 'Bing Image Creator', url: 'https://www.bing.com/images/create', category: 'image', freeTier: 'free', freeNote: '매일 무료 부스트 생성', skills: ['writing', 'general'], description: 'DALL-E 기반 무료 고화질 그림 생성' },
  { rank: 68, id: 'ideogram', name: 'Ideogram', url: 'https://ideogram.ai/', category: 'image', freeTier: 'freemium', freeNote: '주간 무료 생성 크레딧', skills: ['writing', 'general'], description: '텍스트·포스터 최강 이미지 생성 AI' },
  { rank: 69, id: 'leonardo_ai', name: 'Leonardo AI', url: 'https://leonardo.ai/', category: 'image', freeTier: 'freemium', freeNote: '매일 150 무료 토큰', skills: ['general'], description: '고품질 일러스트·포토리얼 무료 생성' },
  { rank: 70, id: 'adobe_firefly', name: 'Adobe Firefly', url: 'https://firefly.adobe.com/', category: 'image', freeTier: 'freemium', freeNote: '월간 무료 생성 크레딧', skills: ['general'], description: '상업 안전·고품질 디자인 이미지 AI' },
  { rank: 71, id: 'recraft', name: 'Recraft', url: 'https://www.recraft.ai/', category: 'image', freeTier: 'freemium', freeNote: '매일 무료 50 크레딧', skills: ['general'], description: '벡터·아이콘·브랜드 일관성 최고 품질' },
  { rank: 72, id: 'playground_ai', name: 'Playground', url: 'https://playground.com/', category: 'image', freeTier: 'freemium', freeNote: '무료 디자인·이미지 생성', skills: ['general'], description: '로고·포스터·그래픽 생성 AI' },
  { rank: 73, id: 'seaart_ai', name: 'SeaArt AI', url: 'https://www.seaart.ai/', category: 'image', freeTier: 'freemium', freeNote: '매일 무료 스태미나', skills: ['general'], description: '실사·애니·FLUX 다모델 무료 생성' },
  { rank: 74, id: 'nightcafe', name: 'NightCafe', url: 'https://creator.nightcafe.studio/', category: 'image', freeTier: 'freemium', freeNote: '매일 무료 5 크레딧', skills: ['general'], description: 'SDXL·FLUX 아트워크 무료 생성' },
  { rank: 75, id: 'craiyon', name: 'Craiyon', url: 'https://www.craiyon.com/', category: 'image', freeTier: 'free', freeNote: '로그인 없이 무제한 무료', skills: ['general'], description: '무료 즉시 웹 이미지 생성기' },
  { rank: 76, id: 'tensor_art', name: 'Tensor.art', url: 'https://tensor.art/', category: 'image', freeTier: 'freemium', freeNote: '매일 무료 크레딧', skills: ['general'], description: '커뮤니티 체크포인트·LoRA 무료 생성' },
  { rank: 77, id: 'canva_ai', name: 'Canva Magic Studio', url: 'https://www.canva.com/', category: 'image', freeTier: 'freemium', freeNote: '무료 계정 이미지 생성', skills: ['writing', 'planning'], description: '프레젠테이션·마케팅 디자인 AI' },
  { rank: 78, id: 'bfl_flux', name: 'Black Forest Labs (FLUX)', url: 'https://blackforestlabs.ai/', category: 'image', freeTier: 'freemium', freeNote: '오픈 가중치·무료 데모', skills: ['general'], description: 'FLUX 차세대 초고화질 이미지 모델' },
  { rank: 79, id: 'midjourney', name: 'Midjourney', url: 'https://www.midjourney.com/', category: 'image', freeTier: 'paid', freeNote: '유료 구독', skills: ['writing', 'general'], description: '최상급 아트워크·시네마틱 이미지 AI' },
  { rank: 80, id: 'figma_ai', name: 'Figma', url: 'https://www.figma.com/', category: 'image', freeTier: 'freemium', freeNote: '스타터 무료 제공', skills: ['planning', 'architecture'], description: 'UI/UX 협업 디자인·프로토타이핑 AI' },

  // 6. 동영상 · 오디오 — 무료 제공 최강 사이트 포함 (13)
  { rank: 81, id: 'kling_ai', name: 'Kling AI', url: 'https://klingai.com/', category: 'video_audio', freeTier: 'freemium', freeNote: '월간 무료 크레딧 제공', skills: ['general'], description: '최상급 물리 모션·시네마틱 영상 AI' },
  { rank: 82, id: 'hailuo_video', name: 'Hailuo AI Video (MiniMax)', url: 'https://hailuoai.video/', category: 'video_audio', freeTier: 'freemium', freeNote: '매일 로그인 무료 크레딧', skills: ['general'], description: '고화질 자연 모션 영상 무료 생성' },
  { rank: 83, id: 'pixverse', name: 'PixVerse', url: 'https://app.pixverse.ai/', category: 'video_audio', freeTier: 'freemium', freeNote: '매일 무료 영상 크레딧', skills: ['general'], description: '빠른 고화질 텍스트/이미지→영상 AI' },
  { rank: 84, id: 'vidu_ai', name: 'Vidu', url: 'https://www.vidu.com/', category: 'video_audio', freeTier: 'freemium', freeNote: '매월 무료 크레딧', skills: ['general'], description: '캐릭터 일관성·고화질 영상 생성 AI' },
  { rank: 85, id: 'pika', name: 'Pika', url: 'https://pika.art/', category: 'video_audio', freeTier: 'freemium', freeNote: '월간 무료 영상 크레딧', skills: ['general'], description: '트렌디한 숏폼·효과 영상 생성 AI' },
  { rank: 86, id: 'luma_ai', name: 'Luma Dream Machine', url: 'https://lumalabs.ai/', category: 'video_audio', freeTier: 'freemium', freeNote: '무료 플랜 체험 제공', skills: ['general'], description: '부드러운 카메라 워크 3D·영상 AI' },
  { rank: 87, id: 'runway', name: 'Runway', url: 'https://runwayml.com/', category: 'video_audio', freeTier: 'freemium', freeNote: '가입 시 무료 125크레딧', skills: ['general'], description: '영화급 Gen-3 영상 생성·편집 AI' },
  { rank: 88, id: 'capcut_ai', name: 'CapCut AI', url: 'https://www.capcut.com/', category: 'video_audio', freeTier: 'freemium', freeNote: '무료 AI 스크립트→영상', skills: ['writing', 'general'], description: '자동 자막·편집·AI 쇼츠 제작' },
  { rank: 89, id: 'heygen', name: 'HeyGen', url: 'https://www.heygen.com/', category: 'video_audio', freeTier: 'freemium', freeNote: '월간 무료 아바타 영상', skills: ['writing', 'translation'], description: 'AI 아바타 프레젠테이션·영상 번역' },
  { rank: 90, id: 'elevenlabs', name: 'ElevenLabs', url: 'https://elevenlabs.io/', category: 'video_audio', freeTier: 'freemium', freeNote: '월 10,000자 무료 음성', skills: ['translation', 'general'], description: '초현실 나레이션·더빙 음성 AI' },
  { rank: 91, id: 'suno', name: 'Suno', url: 'https://suno.com/', category: 'video_audio', freeTier: 'freemium', freeNote: '매일 무료 50크레딧(10곡)', skills: ['general'], description: '영상 BGM·보컬 음악 무료 작곡 AI' },
  { rank: 92, id: 'udio', name: 'Udio', url: 'https://www.udio.com/', category: 'video_audio', freeTier: 'freemium', freeNote: '매일 무료 음악 생성', skills: ['general'], description: '스튜디오급 음질 보컬·BGM 생성 AI' },
  { rank: 93, id: 'sora', name: 'Sora', url: 'https://sora.com/', category: 'video_audio', freeTier: 'paid', freeNote: 'ChatGPT Plus 포함', skills: ['general'], description: 'OpenAI 고화질 텍스트→비디오 AI' },

  // 7. 생산성 · 에이전트 · 자동화 (7)
  { rank: 94, id: 'make_com', name: 'Make', url: 'https://www.make.com/', category: 'agent', freeTier: 'freemium', freeNote: '월 1,000작업 무료', skills: ['planning', 'architecture'], description: '시각적 노코드 AI 워크플로우 자동화' },
  { rank: 95, id: 'zapier', name: 'Zapier AI', url: 'https://zapier.com/', category: 'agent', freeTier: 'freemium', freeNote: '월 100작업 무료', skills: ['planning', 'general'], description: '앱 간 자동화·AI 에이전트 연동' },
  { rank: 96, id: 'n8n', name: 'n8n', url: 'https://n8n.io/', category: 'agent', freeTier: 'free', freeNote: '셀프호스팅 무료', skills: ['architecture', 'coding'], description: '개발자용 워크플로우·AI 에이전트 엔진' },
  { rank: 97, id: 'lindy_ai', name: 'Lindy', url: 'https://www.lindy.ai/', category: 'agent', freeTier: 'freemium', freeNote: '무료 스타터 크레딧', skills: ['planning', 'writing'], description: '이메일·일정·업무 처리 개인 AI 비서' },
  { rank: 98, id: 'gamma_app', name: 'Gamma', url: 'https://gamma.app/', category: 'agent', freeTier: 'freemium', freeNote: '무료 400크레딧', skills: ['writing', 'planning'], description: '프레젠테이션·문서 자동 디자인 AI' },
  { rank: 99, id: 'otter_ai', name: 'Otter.ai', url: 'https://otter.ai/', category: 'agent', freeTier: 'freemium', freeNote: '월 300분 무료 녹취', skills: ['writing', 'analysis'], description: '실시간 회의 녹취·액션아이템 요약' },
  { rank: 100, id: 'fathom_video', name: 'Fathom', url: 'https://fathom.video/', category: 'agent', freeTier: 'free', freeNote: '개인 무제한 무료', skills: ['writing', 'analysis'], description: '화상회의 자동 기록·요약 어시스턴트' },
];

export const AI_SITES_100_MAP = new Map<string, AiCatalogSite>(
  AI_SITES_100.map((site) => [site.id, site])
);

export interface WorkModePreset {
  id: WorkMode;
  label: string;
  shortLabel: string;
  description: string;
  defaultOrchestrationMode: OrchestrationMode;
  crossVerify: boolean;
  placeholder: string;
  examplePrompt: string;
  recommendedSiteIds: string[]; // 9 slots
  slotRoles: string[]; // 9 role memos
}

export const WORK_MODE_PRESETS: Record<WorkMode, WorkModePreset> = {
  chat: {
    id: 'chat',
    label: '일반 대화',
    shortLabel: '대화',
    description: '여러 AI와 한 번에 대화하거나 답변을 비교해 가장 정확한 답을 얻습니다.',
    defaultOrchestrationMode: 'broadcast',
    crossVerify: false,
    placeholder: '궁금한 내용을 편하게 물어보세요... (Ctrl+Enter 실행)',
    examplePrompt: '이번 주 글로벌 증시 주요 변수 5가지와 개인 투자자가 체크할 핵심 지표를 쉽게 정리해줘.',
    recommendedSiteIds: ['chatgpt', 'claude', 'gemini', 'perplexity', 'grok', 'deepseek', 'copilot', 'mistral', 'poe'],
    slotRoles: ['메인 대화', '깊은 설명', '구글 연동', '최신 검색', '트렌드', '논리 추론', '오피스 보조', '빠른 응답', '멀티 비교'],
  },
  search: {
    id: 'search',
    label: '검색 · 리서치',
    shortLabel: '검색·리서치',
    description: '자료조사를 시장·논문·경쟁사·트렌드 9개 관점으로 자동 분할 조사 후 출처와 함께 통합합니다.',
    defaultOrchestrationMode: 'split',
    crossVerify: false,
    placeholder: '조사할 주제를 적으면 9개 검색·학술 AI가 영역별로 나눠 조사합니다...',
    examplePrompt: '2026년 글로벌 AI 에이전트 시장 규모, 주요 경쟁사 비교, 학술 동향 및 국내 도입 사례를 분할 조사해줘.',
    recommendedSiteIds: ['perplexity', 'gemini', 'exa_ai', 'tavily', 'consensus', 'elicit', 'notebooklm', 'you_com', 'brave_leo'],
    slotRoles: ['총괄 기획·출처', '종합 웹 조사', '시맨틱 검색', '실시간 팩트', '학술 논문', '문헌 추출', '자료 종합', '뉴스·사례', '비교 검증'],
  },
  coding: {
    id: 'coding',
    label: '코딩 (대장기획 · 크로스검증)',
    shortLabel: '코딩',
    description: '대장(#1)이 모듈별로 기획 → 9개 코딩 AI가 분할 구현 → 다른 AI가 크로스 검증 후 최종 통합합니다.',
    defaultOrchestrationMode: 'split',
    crossVerify: true,
    placeholder: '만들 기능이나 앱을 적으면 대장이 설계→9분할 코딩→교차 검증까지 자동 진행합니다...',
    examplePrompt: '실시간 주식 관심종목 알림 웹앱의 TypeScript 아키텍처, API 서버, 프론트엔드 UI, 보안 검증, 유닛 테스트를 분할 구현하고 크로스 검증해줘.',
    recommendedSiteIds: ['claude', 'deepseek', 'chatgpt', 'cursor', 'vercel_v0', 'github_copilot', 'qodo', 'coderabbit', 'google_aistudio'],
    slotRoles: ['대장 · 아키텍트', '백엔드·알고리즘', 'API·상태설계', 'IDE 리팩토링', 'UI 컴포넌트', '통합 구현', 'QA·테스트', '보안·코드리뷰', '성능·크로스검증'],
  },
  image: {
    id: 'image',
    label: '그림 생성 (무료 AI)',
    shortLabel: '그림 생성',
    description: '무료 제공 최고 품질 이미지 AI 9곳에 맞춰 스타일·구도·조명별 고화질 프롬프트와 추천 조합을 자동 분할합니다.',
    defaultOrchestrationMode: 'split',
    crossVerify: false,
    placeholder: '그릴 그림 주제를 적으면 무료 AI 9종별 최고 품질 프롬프트·구도·스타일을 분할 생성합니다...',
    examplePrompt: '미래형 서울 한강 야경 위의 투명 유리 카페 — 포토리얼, 지브리풍, 사이버펑크, 포스터 타이포 등 무료 이미지 AI별 최고 품질 프롬프트 제작.',
    recommendedSiteIds: ['ideogram', 'leonardo_ai', 'adobe_firefly', 'recraft', 'bing_image_creator', 'playground_ai', 'seaart_ai', 'nightcafe', 'canva_ai'],
    slotRoles: ['대장·아트디렉터', '포토리얼(무료)', '상업안전(무료)', '벡터·로고(무료)', 'DALL-E(무료)', '포스터(무료)', '실사·FLUX(무료)', '아트워크(무료)', '디자인편집(무료)'],
  },
  video: {
    id: 'video',
    label: '동영상 제작 (무료 AI)',
    shortLabel: '동영상',
    description: '무료 영상·음성·BGM AI 9곳으로 스토리보드·장면별 영상 프롬프트·카메라 연출·나레이션·음악을 분할 제작합니다.',
    defaultOrchestrationMode: 'split',
    crossVerify: false,
    placeholder: '만들 영상 주제를 적으면 무료 영상 AI별 장면 분할·프롬프트·나레이션·BGM까지 한 번에 설계합니다...',
    examplePrompt: '30초짜리 친환경 스마트워치 런칭 홍보 영상 — 6개 씬 분할, Kling/Hailuo/PixVerse 무료 영상 프롬프트, 나레이션 및 Suno BGM 구성.',
    recommendedSiteIds: ['kling_ai', 'hailuo_video', 'pixverse', 'vidu_ai', 'pika', 'luma_ai', 'runway', 'elevenlabs', 'suno'],
    slotRoles: ['대장·총괄감독', '메인씬(무료)', '모션씬(무료)', '일관성씬(무료)', '숏폼효과(무료)', '카메라워크(무료)', '시네마틱(무료)', '나레이션(무료)', 'BGM작곡(무료)'],
  },
  analysis: {
    id: 'analysis',
    label: '심층 분석',
    shortLabel: '분석',
    description: '데이터·리스크·찬반 논점을 여러 AI가 작성→반박→판정→역검증으로 꼼꼼히 분석합니다.',
    defaultOrchestrationMode: 'debate',
    crossVerify: true,
    placeholder: '분석할 이슈·사업안·투자 아이디어를 적으면 다각도 찬반 토론과 검증 보고서를 만듭니다...',
    examplePrompt: '구독형 AI SaaS 가격 정책을 월 19달러 vs 사용량 과금 중 무엇으로 가져갈지 수익성·이탈률·리스크를 다각도 심층 분석해줘.',
    recommendedSiteIds: ['claude', 'gemini', 'chatgpt', 'deepseek', 'perplexity', 'grok', 'notebooklm', 'kimi_ai', 'mistral'],
    slotRoles: ['분석 총괄(A)', '비판·반박(B)', '객관 판정(C)', '수치 역검증(D)', '최종 서명(E)', '최신 반례', '장문 근거', '리스크 점검', '요약 정리'],
  },
  create: {
    id: 'create',
    label: '콘텐츠 생성',
    shortLabel: '생성',
    description: '기획서·블로그·번역·마케팅 문구를 9개 AI가 초안→보완→교정 순차 파이프라인으로 완성합니다.',
    defaultOrchestrationMode: 'pipeline',
    crossVerify: false,
    placeholder: '작성할 글·기획서·제안서·번역 주제를 적으면 초안부터 최종 교정까지 다듬어줍니다...',
    examplePrompt: '글로벌 투자자 대상 IR 피치덱 스토리라인, 한·영 요약문, 핵심 Q&A 스크립트를 완성도 높게 작성해줘.',
    recommendedSiteIds: ['chatgpt', 'claude', 'wrtn', 'clova_x', 'deepl', 'grammarly', 'gamma_app', 'notion_ai', 'gemini'],
    slotRoles: ['구조 기획', '핵심 초안', '한국어 카피', '국내 톤앤매너', '영문 번역', '문법 교정', '슬라이드 구성', '문서 다듬기', '최종 검수'],
  },
};

export const WORK_MODE_ORDER: WorkMode[] = [
  'chat',
  'search',
  'coding',
  'image',
  'video',
  'analysis',
  'create',
];

/** 100개 카탈로그 항목으로부터 표준 SiteAdapterConfig 객체를 생성한다. */
export function createAdapterFromCatalogSite(site: AiCatalogSite): SiteAdapterConfig {
  return {
    id: site.id,
    name: site.name,
    url: site.url,
    newChatUrl: site.url,
    selectors: {
      input: '',
      send: '',
      stop: '',
      response: '',
      loginButton: '',
    },
    newlineMode: 'insertText',
    loginUrlPatterns: ['/auth', '/login', 'accounts.google.com', 'login.live.com'],
    rateLimitPatterns: ['limit', '한도', 'try again later', 'too many requests'],
    maxInputChars: 30000,
    stableMs: 2500,
    hardTimeoutMs: 300000,
    cooldownMs: 600000,
    defaultSkills: site.skills.length > 0 ? site.skills : ['general'],
    calibratedAt: null,
    browserVersion: null,
  };
}
