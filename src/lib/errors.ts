import { scrub } from './privacy'

export type ErrorCategory =
  | 'connection'
  | 'auth'
  | 'model'
  | 'permission'
  | 'dependency'
  | 'tests'
  | 'conflict'
  | 'interrupted'
  | 'context'
  | 'cost'
  | 'unknown'

export type RecoveryActionKind =
  | 'retry'
  | 'switchAgent'
  | 'openProviders'
  | 'openPermissions'
  | 'openReview'
  | 'inspectContext'
  | 'openLimits'
  | 'instructions'

export interface ErrorDiagnosis {
  category: ErrorCategory
  title: string
  cause: string
  instructions?: string
  technical: string
  actions: RecoveryActionKind[]
  avoidRepeatWarning?: string
}

export interface DiagnoseOptions {
  runtime?: string
  agent?: string
  status?: string
  hasAppliedEffects?: boolean
}

export const actionLabels: Record<RecoveryActionKind, string> = {
  retry: 'Tentar novamente',
  switchAgent: 'Trocar agente',
  openProviders: 'Configurar provedor',
  openPermissions: 'Revisar permissões',
  openReview: 'Abrir revisão',
  inspectContext: 'Ver contexto',
  openLimits: 'Ajustar limites',
  instructions: 'Ver instruções',
}

function makeDiagnosis(
  category: ErrorCategory,
  title: string,
  cause: string,
  actions: RecoveryActionKind[],
  technical: string,
  opts?: DiagnoseOptions,
  instructions?: string,
): ErrorDiagnosis {
  const avoidRepeatWarning = opts?.hasAppliedEffects
    ? 'Esta tentativa já aplicou ou gravou alterações. Revise o estado atual antes de repetir para evitar duplicar efeitos.'
    : undefined
  return {
    category,
    title,
    cause,
    instructions,
    technical,
    actions,
    avoidRepeatWarning,
  }
}

export function diagnoseError(raw: string, opts?: DiagnoseOptions): ErrorDiagnosis {
  const technical = scrub(raw || '').trim()
  const lower = technical.toLowerCase()
  const actor = opts?.agent || opts?.runtime

  if (
    /\b401\b|unauthorized|invalid_api_key|incorrect api key|chave inv[aá]lida|chave recusada|credencial|authentication|api[_ -]?key|token inv[aá]lido|chave ausente/.test(
      lower,
    )
  ) {
    return makeDiagnosis(
      'auth',
      'Credencial recusada ou ausente',
      'O provedor recusou a chave ou token configurado. Atualize ou teste a credencial antes de tentar novamente.',
      ['openProviders', 'switchAgent', 'retry'],
      technical,
      opts,
    )
  }

  if (
    /\b429\b|rate[- ]?limit|too many requests|quota|custo excedido|orçamento|teto de custo|uso não informado|budget|limite de taxa|limite/.test(
      lower,
    )
  ) {
    return makeDiagnosis(
      'cost',
      'Limite de custo ou taxa atingido',
      'A execução atingiu o limite de custo configurado ou a cota de requisições do provedor.',
      ['openLimits', 'openProviders', 'switchAgent', 'retry'],
      technical,
      opts,
    )
  }

  if (
    /context_length|maximum context|janela de contexto|maior que 8 mib|anexo|arquivo ausente|muito grande|token limit|prompt is too long|context window/.test(
      lower,
    )
  ) {
    return makeDiagnosis(
      'context',
      'Contexto acima do limite ou indisponível',
      'Os arquivos ou mensagens selecionados excedem o limite suportado ou não puderam ser lidos.',
      ['inspectContext', 'switchAgent', 'retry'],
      technical,
      opts,
    )
  }

  if (
    /conflito|vers[aã]o da proposta mudou|o patch mudou|o disco mudou|o editor mudou|marcadores de conflito|concilie/.test(
      lower,
    )
  ) {
    return makeDiagnosis(
      'conflict',
      'Conflito com alterações recentes',
      'O arquivo original ou o editor mudou depois que a proposta foi gerada. Atualize e concilie as mudanças na revisão.',
      ['openReview', 'retry'],
      technical,
      opts,
    )
  }

  if (
    /n[aã]o foi encontrado|no such file or directory|enoent|command not found|not found in path|execut[aá]vel|bin[aá]rio|docker/.test(
      lower,
    )
  ) {
    return makeDiagnosis(
      'dependency',
      actor ? `Não foi possível iniciar ${actor}` : 'Programa ou dependência ausente',
      'O programa ou dependência necessária não foi encontrada neste computador ou no caminho configurado.',
      ['instructions', 'switchAgent', 'openProviders', 'retry'],
      technical,
      opts,
      'Verifique se o programa está instalado e acessível no PATH do sistema, ou escolha outro agente/provedor nas configurações.',
    )
  }

  if (
    /\b403\b|forbidden|permiss[aã]o|n[aã]o autoriz|n[aã]o est[aá] autorizado|autorize este projeto|confian[çc]a|escrita bloqueada|somente leitura|permission denied|eacces|pol[ií]tica atual/.test(
      lower,
    )
  ) {
    return makeDiagnosis(
      'permission',
      'Permissão necessária ou negada',
      'A operação foi bloqueada pelas permissões do projeto, da tarefa ou do sistema.',
      ['openPermissions', 'switchAgent', 'retry'],
      technical,
      opts,
    )
  }

  if (
    /model_not_found|modelo indispon[ií]vel|unknown model|unsupported model|does not exist|\b404\b.*model|capacidade/.test(
      lower,
    )
  ) {
    return makeDiagnosis(
      'model',
      'Modelo indisponível ou incompatível',
      'O modelo selecionado não está disponível neste provedor ou não suporta as capacidades pedidas.',
      ['switchAgent', 'openProviders', 'retry'],
      technical,
      opts,
    )
  }

  if (
    /econnrefused|enotfound|etimedout|timed out|timeout|conex[aã]o|network|\b502\b|\b503\b|\b504\b|servidor encerrou|error sending request|failed to connect|tempo.*esgotado/.test(
      lower,
    )
  ) {
    return makeDiagnosis(
      'connection',
      'Falha de conexão com o provedor',
      'Não foi possível se conectar ao provedor ou serviço configurado dentro do tempo esperado.',
      ['retry', 'openProviders', 'switchAgent'],
      technical,
      opts,
    )
  }

  if (/terminou com c[oó]digo|exit code|verifica[çc][aã]o|teste|saiu com/.test(lower)) {
    return makeDiagnosis(
      'tests',
      'A execução ou verificação falhou',
      'O comando ou executor retornou erro. Abra os detalhes técnicos para conferir a saída registrada.',
      ['retry', 'openReview', 'switchAgent'],
      technical,
      opts,
    )
  }

  if (
    opts?.status === 'interrupted' ||
    opts?.status === 'cancelled' ||
    /interromp|cancelad|cancelled|aborted/.test(lower)
  ) {
    return makeDiagnosis(
      'interrupted',
      'Execução interrompida antes de concluir',
      'A tentativa foi interrompida antes do fim. Revise o estado parcial antes de tentar novamente.',
      ['retry', 'openReview', 'switchAgent'],
      technical,
      opts,
    )
  }

  const firstLine = technical.split('\n')[0]?.slice(0, 180)
  return makeDiagnosis(
    'unknown',
    'Não foi possível concluir a operação',
    firstLine || 'Ocorreu uma falha inesperada durante a operação.',
    ['retry', 'switchAgent'],
    technical,
    opts,
  )
}
