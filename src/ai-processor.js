const Anthropic = require('@anthropic-ai/sdk');
const { getProfileSummary } = require('../config/profile');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

/**
 * Analyse un message WhatsApp et extrait UNE OU PLUSIEURS offres d'emploi.
 * Retourne { is_job_offer, jobs: [...] } — jobs est toujours un tableau.
 * Retourne null en cas d'erreur.
 */
async function analyzeMessage(messageText) {
  const prompt = `Tu es un assistant spécialisé dans l'analyse des offres d'emploi.

Analyse le message suivant. Il peut contenir UNE seule offre, OU PLUSIEURS postes à la fois (liste de recrutement groupée).

MESSAGE:
---
${messageText.slice(0, 4000)}
---

Instructions:
1. Si ce n'est PAS une offre d'emploi, réponds: {"is_job_offer": false, "jobs": []}
2. Si c'est UNE offre unique, réponds avec un tableau jobs à 1 élément.
3. Si c'est une LISTE de plusieurs postes distincts, retourne un objet par poste (max 10).

Chaque poste doit avoir:
- "poste": titre précis du poste (PAS "Multiples postes")
- "entreprise": nom de l'entreprise ou null
- "lieu": ville/pays ou Remote ou null
- "type_contrat": CDI/CDD/Stage/Alternance/Freelance ou null
- "deadline": date limite ou null
- "contact": email ou téléphone ou null
- "resume": description du poste en 1-2 phrases

Réponds UNIQUEMENT avec ce JSON valide, sans texte avant ou après:
{
  "is_job_offer": true,
  "jobs": [
    {
      "poste": "...",
      "entreprise": "...",
      "lieu": "...",
      "type_contrat": "...",
      "deadline": null,
      "contact": null,
      "resume": "..."
    }
  ]
}`;

  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 2048,
      messages: [{ role: 'user', content: prompt }],
    });

    const text = response.content[0].text.trim();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('Aucun JSON trouvé dans la réponse');

    const result = JSON.parse(jsonMatch[0]);

    // Normalisation : s'assurer que jobs est toujours un tableau
    if (!result.jobs || !Array.isArray(result.jobs)) {
      result.jobs = [];
    }

    return result;

  } catch (err) {
    console.error('[AI] Erreur analyse message:', err.message);
    return null;
  }
}

/**
 * Vérifie rapidement si un message pourrait être une offre (pré-filtre léger).
 * Évite d'appeler Claude pour des messages manifestement hors sujet.
 */
function quickFilter(text) {
  const keywords = [
    'recrute', 'recrutement', 'offre d\'emploi', 'poste', 'candidature',
    'cdi', 'cdd', 'stage', 'alternance', 'freelance', 'hiring', 'job',
    'cv', 'lettre de motivation', 'embauche', 'opportunité', 'emploi',
    'ingénieur', 'développeur', 'manager', 'consultant', 'analyst',
    'apply', 'postuler', 'rejoindre notre équipe', 'we are looking',
  ];
  const lowerText = text.toLowerCase();
  return keywords.some(kw => lowerText.includes(kw));
}

/**
 * Score une offre d'emploi par rapport au profil d'un utilisateur spécifique.
 * @param {Object} jobInfo - Infos génériques de l'offre (poste, lieu, type_contrat, resume...)
 * @param {Object} userProfile - Profil extrait du CV de l'utilisateur
 * @returns {{ pertinence_score, raison_score, points_forts, points_faibles }}
 */
async function scoreJobForUser(jobInfo, userProfile) {
  const profileText = `
Nom: ${userProfile.nom || 'Non précisé'}
Expérience: ${userProfile.annees_experience || '?'} ans (${userProfile.niveau || userProfile.niveau_poste || '?'})
Niveau de poste recherché: ${userProfile.niveau_poste || 'Non précisé'}
Compétences: ${(userProfile.competences_techniques || []).join(', ')}
Contrats recherchés: ${(userProfile.contrats_recherches || []).join(', ')}
Lieux acceptés: ${(userProfile.lieux_acceptes || []).join(', ')}
Mode de travail: ${(userProfile.modes_travail || []).join(', ') || 'Non précisé'}
Secteurs préférés: ${(userProfile.secteurs_preferes || []).join(', ')}
Mots-clés exclus: ${(userProfile.mots_cles_exclus || []).join(', ') || 'Aucun'}
Langues: ${(userProfile.langues || []).join(', ')}
  `.trim();

  const prompt = `Tu es un expert RH. Score la correspondance entre cette offre et ce profil candidat.

OFFRE D'EMPLOI:
- Poste: ${jobInfo.poste || 'Non précisé'}
- Entreprise: ${jobInfo.entreprise || 'Non précisé'}
- Lieu: ${jobInfo.lieu || 'Non précisé'}
- Contrat: ${jobInfo.type_contrat || 'Non précisé'}
- Résumé: ${jobInfo.resume || 'Non précisé'}

PROFIL CANDIDAT:
${profileText}

Calcule un score de pertinence de 0 à 100 basé sur la correspondance réelle.

Réponds UNIQUEMENT avec un objet JSON valide:
{
  "pertinence_score": 0 à 100,
  "raison_score": "explication courte en 3-5 mots clés",
  "points_forts": ["point 1", "point 2"],
  "points_faibles": ["point 1"]
}`;

  try {
    const response = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 512,
      messages: [{ role: 'user', content: prompt }],
    });

    const text = response.content[0].text.trim();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('Aucun JSON trouvé');
    return JSON.parse(jsonMatch[0]);
  } catch (err) {
    console.error('[AI] Erreur scoring utilisateur:', err.message);
    return { pertinence_score: 0, raison_score: 'Erreur scoring', points_forts: [], points_faibles: [] };
  }
}

/**
 * Extrait les informations de profil depuis le texte d'un CV.
 * Retourne un objet JSON structuré compatible avec profile-data.json.
 */
async function extractProfileFromCV(cvText) {
  const prompt = `Tu es un expert RH. Analyse ce CV et extrait les informations structurées.

CV:
---
${cvText.slice(0, 8000)}
---

Réponds UNIQUEMENT avec un objet JSON valide, sans texte avant ou après:

{
  "nom": "Prénom NOM",
  "email": "email@example.com",
  "resume": "résumé professionnel en 2-3 phrases",
  "competences_techniques": ["skill1", "skill2"],
  "competences_douces": ["skill1", "skill2"],
  "annees_experience": 5,
  "niveau": "Junior ou Confirmé ou Senior",
  "langues": ["Français (natif)", "Anglais (courant)"],
  "contrats_recherches": ["CDI", "Freelance"],
  "lieux_acceptes": ["Abidjan", "Remote"],
  "secteurs_preferes": ["Tech", "Fintech"],
  "salaire_min": 0,
  "salaire_max": 0,
  "devise": "EUR"
}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1024,
    messages: [{ role: 'user', content: prompt }],
  });

  const text = response.content[0].text.trim();
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error('Aucun JSON trouvé dans la réponse');
  return JSON.parse(jsonMatch[0]);
}

module.exports = { analyzeMessage, quickFilter, scoreJobForUser, extractProfileFromCV };
