# Tests locaux des adhésions

Depuis `docs/inscriptions`, avec Node.js 24 et les dépendances déjà disponibles localement, exécuter les deux suites.

```powershell
node --test --test-isolation=none tests/contrat.test.mjs
node --test --test-isolation=none tests/navigateur.test.mjs
```

La première suite n’utilise que Node.js. La seconde utilise le paquet `playwright` et Chrome installé localement. Si Playwright se trouve hors de l’arborescence du projet, définir `NODE_PATH` dans le terminal vers le dossier `node_modules` qui le contient. Le canal du navigateur est configurable par `CV77_CHROME`.

## Isolation

Les tests navigateur créent des contextes éphémères hors ligne et interceptent toutes les requêtes. Les deux origines HTTPS sur la boucle locale sont simulées, sans serveur à démarrer. Les réponses aux lectures locales et aux POST de l’iframe sont construites en mémoire. Les campagnes de test, la configuration du transport et les délais raccourcis concernent uniquement ces réponses.

Les scénarios utilisent des identités fictives et le logo du club comme image de test. L’impression A4 est contrôlée en mémoire. Aucun fichier PDF n’est conservé. Ne jamais utiliser un lien de renouvellement réel pour ces tests.

## Comportement attendu

- Les campagnes livrées restent fermées. Le transport DEV reste verrouillé sans destination, origine de formulaire, origine de réponse et chemin de fenêtre vérifiés.
- La première tentative fige le JSON. Après 45 secondes sans réponse vérifiée, une reprise manuelle est proposée. Les tentatives sont limitées à trois en tout, avec une attente de 5 puis 10 secondes. Le navigateur ne renvoie jamais spontanément la demande.
- Seule la référence année et identifiant reste dans la session de l’onglet. Un rechargement perd le bulletin et suspend toute nouvelle demande pour cette année dans cet onglet. Transmettre la référence au club pour rapprochement. Ne pas contourner le blocage en changeant d’onglet ou en effaçant le stockage.
- Seule une réponse corrélée et valide avec `ok: true`, `REGISTERED` et un numéro de la campagne confirme l’inscription. L’état de chaque notification reste indépendant.

## Recette DEV ultérieure

Lors d’une recette autorisée, vérifier les origines HTTPS et le chemin réel de la fenêtre Google après redirections, les liens de test et leur révocation, la preuve de gratuité, le contrôle du montant, le rejeu sans doublon et le rapprochement du journal. Contrôler séparément le PDF serveur, les pièces, le classement annuel et les deux courriels dans la boîte de test. Vérifier également la signature tactile et le rendu imprimé sur les appareils visés.
