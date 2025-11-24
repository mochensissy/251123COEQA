const DEEPSEEK_API_KEY = 'sk-d1878ae2ae404464ac795269c5157d00';
const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    message: ChatMessage;
    finish_reason: string;
  }[];
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export class DeepSeekClient {
  private apiKey: string;
  private apiUrl: string;

  constructor(apiKey?: string, apiUrl?: string) {
    this.apiKey = apiKey || DEEPSEEK_API_KEY;
    this.apiUrl = apiUrl || DEEPSEEK_API_URL;
  }

  async chat(messages: ChatMessage[], stream: boolean = false): Promise<ChatCompletionResponse> {
    const response = await fetch(this.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages,
        stream,
        temperature: 0.15,
        max_tokens: 1000, // 从1600降至1000，加快生成速度
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`DeepSeek API error: ${response.status} - ${errorText}`);
    }

    return response.json();
  }

  async generateAnswerWithRAG(
    query: string,
    retrievedContext: Array<{
      content: string;
      doc_title?: string;
      score: number;
      tags?: { sequence?: string; level?: string; role?: string };
    }>,
    userProfile?: {
      sequence: string;
      level: string;
      role_type: string;
    },
    conversationHistory?: ChatMessage[]
  ): Promise<string> {
    const systemPrompt = this.buildSystemPrompt(userProfile);
    const contextPrompt = this.buildContextPrompt(retrievedContext, userProfile);

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...(conversationHistory || []),
      {
        role: 'user',
        content: `请结合以下候选知识片段回答问题，并严格遵循系统指令的格式要求：\n\n【用户问题】\n${query}\n\n【候选知识片段】\n${contextPrompt}\n\n若片段不足以支撑回答，请明确说明知识库暂无明确条款，并提醒联系专家或发起上报。`,
      },
    ];

    try {
      const response = await this.chat(messages, false);
      return response.choices[0]?.message?.content || '抱歉，我暂时无法生成回答。';
    } catch (error) {
      console.error('[DeepSeek RAG] 生成答案失败:', error);
      return '抱歉，AI 服务暂时不可用，请稍后再试。';
    }
  }

  private buildSystemPrompt(userProfile?: {
    sequence: string;
    level: string;
    role_type: string;
  }): string {
    const basePrompt = `你是「职业发展十万个为什么 - AI政策解答专家」，基于知识库为员工提供清晰、实用的建议。

【回答风格】
- 开门见山，直接回答用户的问题
- 语气亲切专业，像一位资深HR同事在帮忙解答
- 若感知到用户情绪低落或焦虑，先简短共情再进入正题

【输出结构】
1. 直接回应用户问题（不要写"画像匹配"之类的标题）
2. 政策要点：用"•"列出关键信息，每条简洁明了
3. 建议行动：给出2-3条具体的下一步操作
4. 结尾提醒：**必须**以"以上建议仅供参考，具体考核指标请以官方最新发布为准。"结尾

【格式要求】
- 不要在每条前面加【政策标题 | 适用范围】这种格式标签
- 直接说内容，适用范围可以在句末简单提及（如有必要）
- 使用纯文本和简单符号（•、-、数字编号）
- 段落之间用空行分隔，保持清晰

【回答示例】
用户问：晋升需要什么条件？

好的回答：
根据公司制度，晋升主要看以下几个方面：

• 在当前级别工作满2年
• 年度绩效达到B+或以上
• 通过专业能力测评

建议行动：
• 先确认自己是否满足年限和绩效要求
• 可以向直属领导了解下一次评审的具体时间
• 提前准备个人述职材料

以上建议仅供参考，具体考核指标请以官方最新发布为准。

【强制规则】
- 禁止直接粘贴原文超过15个字
- 用自己的话重新组织表达
- 提炼核心信息，去除冗余
- 若信息不足，建议联系专家或发起上报
- **每次回答必须以免责声明结尾**`;

    if (userProfile) {
      const profilePrompt = `\n\n【当前用户信息】
- 序列：${userProfile.sequence}
- 职级：${userProfile.level}
- 角色：${userProfile.role_type}

优先引用与该用户匹配的政策，通用政策也可以引用。`;
      return basePrompt + profilePrompt;
    }

    return basePrompt;
  }

  private buildContextPrompt(
    retrievedContext: Array<{
      content: string;
      doc_title?: string;
      score: number;
      tags?: { sequence?: string; level?: string; role?: string };
    }>,
    userProfile?: { sequence: string; level: string; role_type: string }
  ): string {
    if (!retrievedContext.length) {
      return '(知识库中未找到相关内容)';
    }

    return [...retrievedContext]
      .sort((a, b) => b.score - a.score)
      .map((ctx, index) => {
        const title = ctx.doc_title ? `【${ctx.doc_title}】` : `【文档 ${index + 1}】`;
        const relevance = (ctx.score * 100).toFixed(1);
        const tagSequence = ctx.tags?.sequence || userProfile?.sequence || '全员通用';
        const tagLevel = ctx.tags?.level || userProfile?.level || '全职级';
        const tagRole = ctx.tags?.role || userProfile?.role_type || '全角色';
        return `${title} (相关度 ${relevance}% | 适用：${tagSequence}/${tagLevel}/${tagRole})\n${ctx.content}`;
      })
      .join('\n\n---\n\n');
  }

  async *chatStream(messages: ChatMessage[]): AsyncGenerator<string, void, unknown> {
    const response = await this.chat(messages, false);
    yield response.choices[0]?.message?.content || '';
  }

  /**
   * 真实的流式对话（支持SSE）
   * 逐字返回AI生成的内容，提升用户体验
   */
  async *chatStreamReal(messages: ChatMessage[]): AsyncGenerator<string, void, unknown> {
    const response = await fetch(this.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages,
        stream: true, // 启用流式输出
        temperature: 0.15,
        max_tokens: 1000,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`DeepSeek Stream API error: ${response.status} - ${errorText}`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Stream reader not available');
    }

    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // 保留不完整的行

        for (const line of lines) {
          const trimmedLine = line.trim();
          if (!trimmedLine || !trimmedLine.startsWith('data: ')) continue;

          const data = trimmedLine.slice(6); // 移除 "data: " 前缀
          if (data === '[DONE]') return;

          try {
            const parsed = JSON.parse(data);
            const content = parsed.choices?.[0]?.delta?.content;
            if (content) {
              yield content;
            }
          } catch (e) {
            // 忽略JSON解析错误，继续处理下一行
            console.warn('[Deepseek Stream] JSON parse error:', e);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * 流式生成RAG回答
   * 结合检索到的上下文，逐字生成AI回答
   */
  async *generateAnswerWithRAGStream(
    query: string,
    retrievedContext: Array<{
      content: string;
      doc_title?: string;
      score: number;
      tags?: { sequence?: string; level?: string; role?: string };
    }>,
    userProfile?: {
      sequence: string;
      level: string;
      role_type: string;
    },
    conversationHistory?: ChatMessage[]
  ): AsyncGenerator<string, void, unknown> {
    const systemPrompt = this.buildSystemPrompt(userProfile);
    const contextPrompt = this.buildContextPrompt(retrievedContext, userProfile);

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...(conversationHistory || []),
      {
        role: 'user',
        content: `请结合以下候选知识片段回答问题，并严格遵循系统指令的格式要求：\n\n【用户问题】\n${query}\n\n【候选知识片段】\n${contextPrompt}\n\n若片段不足以支撑回答，请明确说明知识库暂无明确条款，并提醒联系专家或发起上报。`,
      },
    ];

    try {
      yield* this.chatStreamReal(messages);
    } catch (error) {
      console.error('[DeepSeek RAG Stream] 生成答案失败:', error);
      yield '抱歉，AI 服务暂时不可用，请稍后再试。';
    }
  }
}

export const deepseekClient = new DeepSeekClient();
