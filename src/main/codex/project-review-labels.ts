import type { UiLanguage } from '../../shared/ui-language.js';

type ReviewKey =
  | 'inspect' | 'back' | 'previousFile' | 'nextFile' | 'previousPage' | 'nextPage'
  | 'binary' | 'oversize' | 'baselineUnavailable' | 'contentUnavailable'
  | 'apply' | 'deny' | 'title' | 'add' | 'modify' | 'delete';

type ReviewLabels = Readonly<Record<ReviewKey, string>>;

const labels: Readonly<Record<UiLanguage, ReviewLabels>> = {
  'en': {
    inspect: 'View differences', back: 'Back to approval',
    previousFile: 'Previous file', nextFile: 'Next file',
    previousPage: 'Previous page', nextPage: 'Next page',
    binary: 'Binary file: no text preview.',
    oversize: 'Too large for a text preview.',
    baselineUnavailable: 'Original changed or is unavailable. No comparison shown.',
    contentUnavailable: 'Staged content could not be verified. No comparison shown.',
    apply: 'Apply changes', deny: 'Deny',
    title: 'Review sandbox changes',
    add: 'Added', modify: 'Modified', delete: 'Deleted'
  },
  'sv-SE': {
    inspect: 'Visa skillnader', back: 'Tillbaka till godkännandet',
    previousFile: 'Föregående fil', nextFile: 'Nästa fil',
    previousPage: 'Föregående sida', nextPage: 'Nästa sida',
    binary: 'Binärfil: ingen textförhandsvisning.',
    oversize: 'Filen är för stor för att förhandsvisas som text.',
    baselineUnavailable: 'Originalet har ändrats eller är inte tillgängligt. Ingen jämförelse visas.',
    contentUnavailable: 'Det gick inte att verifiera det förberedda innehållet. Ingen jämförelse visas.',
    apply: 'Tillämpa ändringar', deny: 'Neka',
    title: 'Granska ändringar från sandlådan',
    add: 'Tillagd', modify: 'Ändrad', delete: 'Borttagen'
  },
  'es-419': {
    inspect: 'Ver diferencias', back: 'Volver a la aprobación',
    previousFile: 'Archivo anterior', nextFile: 'Archivo siguiente',
    previousPage: 'Página anterior', nextPage: 'Página siguiente',
    binary: 'Archivo binario: no hay vista previa de texto.',
    oversize: 'El archivo es demasiado grande para obtener una vista previa de texto.',
    baselineUnavailable: 'El original cambió o no está disponible. No se muestra la comparación.',
    contentUnavailable: 'No se pudo verificar el contenido preparado. No se muestra la comparación.',
    apply: 'Aplicar cambios', deny: 'Denegar',
    title: 'Revisar los cambios del entorno aislado',
    add: 'Agregado', modify: 'Modificado', delete: 'Eliminado'
  },
  'de': {
    inspect: 'Unterschiede anzeigen', back: 'Zurück zur Freigabe',
    previousFile: 'Vorherige Datei', nextFile: 'Nächste Datei',
    previousPage: 'Vorherige Seite', nextPage: 'Nächste Seite',
    binary: 'Binärdatei: keine Textvorschau.',
    oversize: 'Datei zu groß für eine Textvorschau.',
    baselineUnavailable: 'Das Original wurde geändert oder ist nicht verfügbar. Es wird kein Vergleich angezeigt.',
    contentUnavailable: 'Der bereitgestellte Inhalt konnte nicht überprüft werden. Es wird kein Vergleich angezeigt.',
    apply: 'Änderungen übernehmen', deny: 'Ablehnen',
    title: 'Änderungen aus der Sandbox prüfen',
    add: 'Hinzugefügt', modify: 'Geändert', delete: 'Gelöscht'
  },
  'fr': {
    inspect: 'Afficher les différences', back: 'Revenir à l’approbation',
    previousFile: 'Fichier précédent', nextFile: 'Fichier suivant',
    previousPage: 'Page précédente', nextPage: 'Page suivante',
    binary: 'Fichier binaire : aucun aperçu du texte.',
    oversize: 'Fichier trop volumineux pour un aperçu du texte.',
    baselineUnavailable: 'L’original a changé ou n’est pas disponible. Aucune comparaison n’est affichée.',
    contentUnavailable: 'Le contenu préparé n’a pas pu être vérifié. Aucune comparaison n’est affichée.',
    apply: 'Appliquer les modifications', deny: 'Refuser',
    title: 'Examiner les modifications du bac à sable',
    add: 'Ajouté', modify: 'Modifié', delete: 'Supprimé'
  },
  'pt-BR': {
    inspect: 'Ver diferenças', back: 'Voltar para a aprovação',
    previousFile: 'Arquivo anterior', nextFile: 'Próximo arquivo',
    previousPage: 'Página anterior', nextPage: 'Próxima página',
    binary: 'Arquivo binário: sem prévia de texto.',
    oversize: 'O arquivo é grande demais para uma prévia de texto.',
    baselineUnavailable: 'O original foi alterado ou está indisponível. A comparação não é exibida.',
    contentUnavailable: 'Não foi possível verificar o conteúdo preparado. A comparação não é exibida.',
    apply: 'Aplicar alterações', deny: 'Negar',
    title: 'Revisar as alterações do ambiente isolado',
    add: 'Adicionado', modify: 'Modificado', delete: 'Excluído'
  },
  'ja': {
    inspect: '差分を表示', back: '承認画面に戻る',
    previousFile: '前のファイル', nextFile: '次のファイル',
    previousPage: '前のページ', nextPage: '次のページ',
    binary: 'バイナリファイルのため、テキストをプレビューできません。',
    oversize: 'ファイルが大きすぎるため、テキストをプレビューできません。',
    baselineUnavailable: '元のファイルが変更されたか、利用できません。差分は表示されません。',
    contentUnavailable: '適用予定の内容を検証できませんでした。差分は表示されません。',
    apply: '変更を適用', deny: '拒否',
    title: 'サンドボックスの変更を確認',
    add: '追加', modify: '変更', delete: '削除'
  },
  'ko': {
    inspect: '차이점 보기', back: '승인 화면으로 돌아가기',
    previousFile: '이전 파일', nextFile: '다음 파일',
    previousPage: '이전 페이지', nextPage: '다음 페이지',
    binary: '바이너리 파일은 텍스트로 미리 볼 수 없습니다.',
    oversize: '파일이 너무 커서 텍스트로 미리 볼 수 없습니다.',
    baselineUnavailable: '원본이 변경되었거나 사용할 수 없어 비교 결과를 표시하지 않습니다.',
    contentUnavailable: '적용할 내용을 검증할 수 없어 비교 결과를 표시하지 않습니다.',
    apply: '변경 사항 적용', deny: '거부',
    title: '샌드박스 변경 사항 검토',
    add: '추가됨', modify: '수정됨', delete: '삭제됨'
  },
  'zh-CN': {
    inspect: '查看差异', back: '返回审批界面',
    previousFile: '上一个文件', nextFile: '下一个文件',
    previousPage: '上一页', nextPage: '下一页',
    binary: '二进制文件，不支持文本预览。',
    oversize: '文件过大，无法预览文本。',
    baselineUnavailable: '原始文件已更改或不可用，无法显示对比结果。',
    contentUnavailable: '无法验证待应用的内容，因此不显示对比结果。',
    apply: '应用更改', deny: '拒绝',
    title: '审查沙盒中的更改',
    add: '已添加', modify: '已修改', delete: '已删除'
  },
  'zh-TW': {
    inspect: '檢視差異', back: '返回核准畫面',
    previousFile: '上一個檔案', nextFile: '下一個檔案',
    previousPage: '上一頁', nextPage: '下一頁',
    binary: '二進位檔案，不提供文字預覽。',
    oversize: '檔案太大，無法預覽文字。',
    baselineUnavailable: '原始檔案已變更或無法使用，因此不顯示比較結果。',
    contentUnavailable: '無法驗證待套用的內容，因此不顯示比較結果。',
    apply: '套用變更', deny: '拒絕',
    title: '檢閱沙箱中的變更',
    add: '已新增', modify: '已修改', delete: '已刪除'
  },
  'ru': {
    inspect: 'Показать различия', back: 'Вернуться к подтверждению',
    previousFile: 'Предыдущий файл', nextFile: 'Следующий файл',
    previousPage: 'Предыдущая страница', nextPage: 'Следующая страница',
    binary: 'Двоичный файл: текстовый предпросмотр недоступен.',
    oversize: 'Файл слишком велик для текстового предпросмотра.',
    baselineUnavailable: 'Оригинал изменён или недоступен. Сравнение не отображается.',
    contentUnavailable: 'Не удалось проверить подготовленное содержимое. Сравнение не отображается.',
    apply: 'Применить изменения', deny: 'Отклонить',
    title: 'Проверить изменения из песочницы',
    add: 'Добавлен', modify: 'Изменён', delete: 'Удалён'
  },
  'tr': {
    inspect: 'Farkları göster', back: 'Onay ekranına dön',
    previousFile: 'Önceki dosya', nextFile: 'Sonraki dosya',
    previousPage: 'Önceki sayfa', nextPage: 'Sonraki sayfa',
    binary: 'İkili dosya için metin önizlemesi yok.',
    oversize: 'Dosya, metin önizlemesi için çok büyük.',
    baselineUnavailable: 'Özgün dosya değişmiş veya kullanılamıyor. Karşılaştırma gösterilmiyor.',
    contentUnavailable: 'Uygulanacak içerik doğrulanamadı. Karşılaştırma gösterilmiyor.',
    apply: 'Değişiklikleri uygula', deny: 'Reddet',
    title: 'Korumalı alandaki değişiklikleri gözden geçir',
    add: 'Eklendi', modify: 'Değiştirildi', delete: 'Silindi'
  },
  'vi': {
    inspect: 'Xem khác biệt', back: 'Quay lại màn hình phê duyệt',
    previousFile: 'Tệp trước', nextFile: 'Tệp tiếp theo',
    previousPage: 'Trang trước', nextPage: 'Trang tiếp theo',
    binary: 'Tệp nhị phân: không có bản xem trước dạng văn bản.',
    oversize: 'Tệp quá lớn để xem trước dưới dạng văn bản.',
    baselineUnavailable: 'Tệp gốc đã thay đổi hoặc không còn truy cập được. Không hiển thị kết quả so sánh.',
    contentUnavailable: 'Không thể xác minh nội dung chờ áp dụng. Không hiển thị kết quả so sánh.',
    apply: 'Áp dụng thay đổi', deny: 'Từ chối',
    title: 'Xem xét các thay đổi trong môi trường cách ly',
    add: 'Đã thêm', modify: 'Đã sửa đổi', delete: 'Đã xóa'
  },
  'bg-BG': {
    inspect: 'Показване на разликите', back: 'Назад към одобрението',
    previousFile: 'Предишен файл', nextFile: 'Следващ файл',
    previousPage: 'Предишна страница', nextPage: 'Следваща страница',
    binary: 'Двоичен файл: няма текстов преглед.',
    oversize: 'Файлът е твърде голям за текстов преглед.',
    baselineUnavailable: 'Оригиналът е променен или не е достъпен. Не се показва сравнение.',
    contentUnavailable: 'Подготвеното съдържание не може да се провери. Не се показва сравнение.',
    apply: 'Прилагане на промените', deny: 'Отказ',
    title: 'Преглед на промените от изолираната среда',
    add: 'Добавен', modify: 'Променен', delete: 'Изтрит'
  },
  'hr-HR': {
    inspect: 'Prikaži razlike', back: 'Natrag na odobrenje',
    previousFile: 'Prethodna datoteka', nextFile: 'Sljedeća datoteka',
    previousPage: 'Prethodna stranica', nextPage: 'Sljedeća stranica',
    binary: 'Binarna datoteka: tekstualni pretpregled nije dostupan.',
    oversize: 'Datoteka je prevelika za tekstualni pretpregled.',
    baselineUnavailable: 'Izvorna datoteka je izmijenjena ili nedostupna. Usporedba nije prikazana.',
    contentUnavailable: 'Nije moguće provjeriti pripremljeni sadržaj. Usporedba nije prikazana.',
    apply: 'Primijeni izmjene', deny: 'Odbij',
    title: 'Pregled izmjena iz izoliranog okruženja',
    add: 'Dodana', modify: 'Izmijenjena', delete: 'Izbrisana'
  },
  'cs-CZ': {
    inspect: 'Zobrazit rozdíly', back: 'Zpět ke schválení',
    previousFile: 'Předchozí soubor', nextFile: 'Další soubor',
    previousPage: 'Předchozí stránka', nextPage: 'Další stránka',
    binary: 'Binární soubor: textový náhled není k dispozici.',
    oversize: 'Soubor je pro textový náhled příliš velký.',
    baselineUnavailable: 'Původní soubor se změnil nebo není dostupný. Porovnání se nezobrazuje.',
    contentUnavailable: 'Připravený obsah se nepodařilo ověřit. Porovnání se nezobrazuje.',
    apply: 'Použít změny', deny: 'Zamítnout',
    title: 'Zkontrolovat změny z izolovaného prostředí',
    add: 'Přidán', modify: 'Změněn', delete: 'Odstraněn'
  },
  'da-DK': {
    inspect: 'Vis forskelle', back: 'Tilbage til godkendelse',
    previousFile: 'Forrige fil', nextFile: 'Næste fil',
    previousPage: 'Forrige side', nextPage: 'Næste side',
    binary: 'Binær fil: ingen tekstforhåndsvisning.',
    oversize: 'Filen er for stor til en tekstforhåndsvisning.',
    baselineUnavailable: 'Originalen er ændret eller er ikke tilgængelig. Der vises ingen sammenligning.',
    contentUnavailable: 'Det klargjorte indhold kunne ikke verificeres. Der vises ingen sammenligning.',
    apply: 'Anvend ændringer', deny: 'Afvis',
    title: 'Gennemgå ændringer fra sandkassen',
    add: 'Tilføjet', modify: 'Ændret', delete: 'Slettet'
  },
  'nl-NL': {
    inspect: 'Verschillen bekijken', back: 'Terug naar goedkeuring',
    previousFile: 'Vorig bestand', nextFile: 'Volgend bestand',
    previousPage: 'Vorige pagina', nextPage: 'Volgende pagina',
    binary: 'Binair bestand: geen tekstvoorbeeld beschikbaar.',
    oversize: 'Het bestand is te groot voor een tekstvoorbeeld.',
    baselineUnavailable: 'Het origineel is gewijzigd of niet beschikbaar. Er wordt geen vergelijking getoond.',
    contentUnavailable: 'De klaargezette inhoud kon niet worden geverifieerd. Er wordt geen vergelijking getoond.',
    apply: 'Wijzigingen toepassen', deny: 'Weigeren',
    title: 'Wijzigingen uit de sandbox beoordelen',
    add: 'Toegevoegd', modify: 'Gewijzigd', delete: 'Verwijderd'
  },
  'et-EE': {
    inspect: 'Kuva erinevused', back: 'Tagasi kinnitamise juurde',
    previousFile: 'Eelmine fail', nextFile: 'Järgmine fail',
    previousPage: 'Eelmine leht', nextPage: 'Järgmine leht',
    binary: 'Kahendfaili teksti eelvaade pole saadaval.',
    oversize: 'Fail on teksti eelvaate jaoks liiga suur.',
    baselineUnavailable: 'Algne fail on muutunud või pole saadaval. Võrdlust ei kuvata.',
    contentUnavailable: 'Rakendamiseks ette valmistatud sisu ei õnnestunud kontrollida. Võrdlust ei kuvata.',
    apply: 'Rakenda muudatused', deny: 'Keeldu',
    title: 'Vaata liivakastis tehtud muudatused üle',
    add: 'Lisatud', modify: 'Muudetud', delete: 'Kustutatud'
  },
  'fi-FI': {
    inspect: 'Näytä erot', back: 'Takaisin hyväksyntään',
    previousFile: 'Edellinen tiedosto', nextFile: 'Seuraava tiedosto',
    previousPage: 'Edellinen sivu', nextPage: 'Seuraava sivu',
    binary: 'Binääritiedosto: tekstin esikatselua ei ole saatavilla.',
    oversize: 'Tiedosto on liian suuri tekstin esikatseluun.',
    baselineUnavailable: 'Alkuperäinen tiedosto on muuttunut tai ei ole saatavilla. Vertailua ei näytetä.',
    contentUnavailable: 'Käyttöön otettavaa sisältöä ei voitu varmentaa. Vertailua ei näytetä.',
    apply: 'Ota muutokset käyttöön', deny: 'Hylkää',
    title: 'Tarkista hiekkalaatikossa tehdyt muutokset',
    add: 'Lisätty', modify: 'Muokattu', delete: 'Poistettu'
  },
  'el-GR': {
    inspect: 'Προβολή διαφορών', back: 'Επιστροφή στην έγκριση',
    previousFile: 'Προηγούμενο αρχείο', nextFile: 'Επόμενο αρχείο',
    previousPage: 'Προηγούμενη σελίδα', nextPage: 'Επόμενη σελίδα',
    binary: 'Δυαδικό αρχείο: δεν υπάρχει προεπισκόπηση κειμένου.',
    oversize: 'Το αρχείο είναι πολύ μεγάλο για προεπισκόπηση κειμένου.',
    baselineUnavailable: 'Το αρχικό αρχείο έχει αλλάξει ή δεν είναι διαθέσιμο. Δεν εμφανίζεται σύγκριση.',
    contentUnavailable: 'Δεν ήταν δυνατή η επαλήθευση του περιεχομένου προς εφαρμογή. Δεν εμφανίζεται σύγκριση.',
    apply: 'Εφαρμογή αλλαγών', deny: 'Απόρριψη',
    title: 'Έλεγχος αλλαγών από το απομονωμένο περιβάλλον',
    add: 'Προστέθηκε', modify: 'Τροποποιήθηκε', delete: 'Διαγράφηκε'
  },
  'hu-HU': {
    inspect: 'Különbségek megtekintése', back: 'Vissza a jóváhagyáshoz',
    previousFile: 'Előző fájl', nextFile: 'Következő fájl',
    previousPage: 'Előző oldal', nextPage: 'Következő oldal',
    binary: 'Bináris fájl: nincs szöveges előnézet.',
    oversize: 'A fájl túl nagy a szöveges előnézethez.',
    baselineUnavailable: 'Az eredeti fájl megváltozott vagy nem érhető el. Az összehasonlítás nem jelenik meg.',
    contentUnavailable: 'Az alkalmazásra előkészített tartalmat nem sikerült ellenőrizni. Az összehasonlítás nem jelenik meg.',
    apply: 'Módosítások alkalmazása', deny: 'Elutasítás',
    title: 'Az elkülönített környezet módosításainak áttekintése',
    add: 'Hozzáadva', modify: 'Módosítva', delete: 'Törölve'
  },
  'it-IT': {
    inspect: 'Mostra differenze', back: 'Torna all’approvazione',
    previousFile: 'File precedente', nextFile: 'File successivo',
    previousPage: 'Pagina precedente', nextPage: 'Pagina successiva',
    binary: 'File binario: anteprima del testo non disponibile.',
    oversize: 'Il file è troppo grande per l’anteprima del testo.',
    baselineUnavailable: 'L’originale è cambiato o non è disponibile. Il confronto non viene mostrato.',
    contentUnavailable: 'Impossibile verificare il contenuto da applicare. Il confronto non viene mostrato.',
    apply: 'Applica modifiche', deny: 'Nega',
    title: 'Esamina le modifiche dell’ambiente isolato',
    add: 'Aggiunto', modify: 'Modificato', delete: 'Eliminato'
  },
  'lv-LV': {
    inspect: 'Rādīt atšķirības', back: 'Atpakaļ uz apstiprināšanu',
    previousFile: 'Iepriekšējais fails', nextFile: 'Nākamais fails',
    previousPage: 'Iepriekšējā lapa', nextPage: 'Nākamā lapa',
    binary: 'Binārs fails: teksta priekšskatījums nav pieejams.',
    oversize: 'Fails ir pārāk liels teksta priekšskatījumam.',
    baselineUnavailable: 'Sākotnējais fails ir mainīts vai nav pieejams. Salīdzinājums netiek rādīts.',
    contentUnavailable: 'Neizdevās pārbaudīt piemērošanai sagatavoto saturu. Salīdzinājums netiek rādīts.',
    apply: 'Piemērot izmaiņas', deny: 'Noraidīt',
    title: 'Pārskatīt izolētajā vidē veiktās izmaiņas',
    add: 'Pievienots', modify: 'Mainīts', delete: 'Izdzēsts'
  },
  'lt-LT': {
    inspect: 'Rodyti skirtumus', back: 'Grįžti į patvirtinimo langą',
    previousFile: 'Ankstesnis failas', nextFile: 'Kitas failas',
    previousPage: 'Ankstesnis puslapis', nextPage: 'Kitas puslapis',
    binary: 'Dvejetainis failas: teksto peržiūra negalima.',
    oversize: 'Failas per didelis teksto peržiūrai.',
    baselineUnavailable: 'Pradinis failas pakeistas arba nepasiekiamas. Palyginimas nerodomas.',
    contentUnavailable: 'Nepavyko patikrinti paruošto turinio. Palyginimas nerodomas.',
    apply: 'Taikyti pakeitimus', deny: 'Atmesti',
    title: 'Peržiūrėti izoliuotoje aplinkoje atliktus pakeitimus',
    add: 'Pridėtas', modify: 'Pakeistas', delete: 'Ištrintas'
  },
  'mt-MT': {
    inspect: 'Uri d-differenzi', back: 'Lura għall-approvazzjoni',
    previousFile: 'Il-fajl ta’ qabel', nextFile: 'Il-fajl li jmiss',
    previousPage: 'Il-paġna ta’ qabel', nextPage: 'Il-paġna li jmiss',
    binary: 'Fajl binarju: il-kontenut ma jistax jintwera bħala test.',
    oversize: 'Il-fajl huwa kbir wisq biex jintwera bħala test.',
    baselineUnavailable: 'Il-fajl oriġinali nbidel jew mhuwiex disponibbli. Ma jintwera ebda paragun.',
    contentUnavailable: 'Il-kontenut imħejji ma setax jiġi vverifikat. Ma jintwera ebda paragun.',
    apply: 'Applika l-bidliet', deny: 'Irrifjuta',
    title: 'Irrevedi l-bidliet mill-ambjent iżolat',
    add: 'Miżjud', modify: 'Mibdul', delete: 'Imħassar'
  },
  'pl-PL': {
    inspect: 'Pokaż różnice', back: 'Wróć do zatwierdzania',
    previousFile: 'Poprzedni plik', nextFile: 'Następny plik',
    previousPage: 'Poprzednia strona', nextPage: 'Następna strona',
    binary: 'Plik binarny: podgląd tekstowy jest niedostępny.',
    oversize: 'Plik jest zbyt duży, aby wyświetlić podgląd tekstowy.',
    baselineUnavailable: 'Oryginalny plik został zmieniony lub jest niedostępny. Porównanie nie jest wyświetlane.',
    contentUnavailable: 'Nie udało się zweryfikować przygotowanej zawartości. Porównanie nie jest wyświetlane.',
    apply: 'Zastosuj zmiany', deny: 'Odrzuć',
    title: 'Sprawdź zmiany w środowisku izolowanym',
    add: 'Dodany', modify: 'Zmieniony', delete: 'Usunięty'
  },
  'pt-PT': {
    inspect: 'Ver diferenças', back: 'Voltar à aprovação',
    previousFile: 'Ficheiro anterior', nextFile: 'Ficheiro seguinte',
    previousPage: 'Página anterior', nextPage: 'Página seguinte',
    binary: 'Ficheiro binário: sem pré-visualização de texto.',
    oversize: 'O ficheiro é demasiado grande para a pré-visualização de texto.',
    baselineUnavailable: 'O original foi alterado ou não está disponível. A comparação não é apresentada.',
    contentUnavailable: 'Não foi possível verificar o conteúdo preparado. A comparação não é apresentada.',
    apply: 'Aplicar alterações', deny: 'Recusar',
    title: 'Rever as alterações do ambiente isolado',
    add: 'Adicionado', modify: 'Modificado', delete: 'Eliminado'
  },
  'ro-RO': {
    inspect: 'Afișează diferențele', back: 'Înapoi la aprobare',
    previousFile: 'Fișierul anterior', nextFile: 'Fișierul următor',
    previousPage: 'Pagina anterioară', nextPage: 'Pagina următoare',
    binary: 'Fișier binar: previzualizarea textului nu este disponibilă.',
    oversize: 'Fișierul este prea mare pentru previzualizarea textului.',
    baselineUnavailable: 'Fișierul original s-a modificat sau nu este disponibil. Comparația nu este afișată.',
    contentUnavailable: 'Conținutul pregătit nu a putut fi verificat. Comparația nu este afișată.',
    apply: 'Aplică modificările', deny: 'Refuză',
    title: 'Verifică modificările din mediul izolat',
    add: 'Adăugat', modify: 'Modificat', delete: 'Șters'
  },
  'sk-SK': {
    inspect: 'Zobraziť rozdiely', back: 'Späť na schválenie',
    previousFile: 'Predchádzajúci súbor', nextFile: 'Nasledujúci súbor',
    previousPage: 'Predchádzajúca strana', nextPage: 'Nasledujúca strana',
    binary: 'Binárny súbor: textový náhľad nie je k dispozícii.',
    oversize: 'Súbor je príliš veľký na textový náhľad.',
    baselineUnavailable: 'Pôvodný súbor sa zmenil alebo nie je dostupný. Porovnanie sa nezobrazuje.',
    contentUnavailable: 'Pripravený obsah sa nepodarilo overiť. Porovnanie sa nezobrazuje.',
    apply: 'Použiť zmeny', deny: 'Zamietnuť',
    title: 'Skontrolovať zmeny z izolovaného prostredia',
    add: 'Pridaný', modify: 'Zmenený', delete: 'Odstránený'
  },
  'sl-SI': {
    inspect: 'Prikaži razlike', back: 'Nazaj na odobritev',
    previousFile: 'Prejšnja datoteka', nextFile: 'Naslednja datoteka',
    previousPage: 'Prejšnja stran', nextPage: 'Naslednja stran',
    binary: 'Dvojiška datoteka: predogled besedila ni na voljo.',
    oversize: 'Datoteka je prevelika za predogled besedila.',
    baselineUnavailable: 'Izvirna datoteka se je spremenila ali ni na voljo. Primerjava ni prikazana.',
    contentUnavailable: 'Pripravljene vsebine ni bilo mogoče preveriti. Primerjava ni prikazana.',
    apply: 'Uveljavi spremembe', deny: 'Zavrni',
    title: 'Preglej spremembe iz peskovnika',
    add: 'Dodana', modify: 'Spremenjena', delete: 'Izbrisana'
  },
  'es-ES': {
    inspect: 'Ver diferencias', back: 'Volver a la aprobación',
    previousFile: 'Archivo anterior', nextFile: 'Archivo siguiente',
    previousPage: 'Página anterior', nextPage: 'Página siguiente',
    binary: 'Archivo binario: no hay vista previa del texto.',
    oversize: 'El archivo es demasiado grande para mostrar una vista previa del texto.',
    baselineUnavailable: 'El original ha cambiado o no está disponible. No se muestra la comparación.',
    contentUnavailable: 'No se ha podido verificar el contenido preparado. No se muestra la comparación.',
    apply: 'Aplicar cambios', deny: 'Denegar',
    title: 'Revisar los cambios del entorno aislado',
    add: 'Añadido', modify: 'Modificado', delete: 'Eliminado'
  },
  'uk-UA': {
    inspect: 'Показати відмінності', back: 'Повернутися до підтвердження',
    previousFile: 'Попередній файл', nextFile: 'Наступний файл',
    previousPage: 'Попередня сторінка', nextPage: 'Наступна сторінка',
    binary: 'Двійковий файл: текстовий перегляд недоступний.',
    oversize: 'Файл завеликий для текстового перегляду.',
    baselineUnavailable: 'Оригінал змінено або він недоступний. Порівняння не відображається.',
    contentUnavailable: 'Не вдалося перевірити підготовлений вміст. Порівняння не відображається.',
    apply: 'Застосувати зміни', deny: 'Відхилити',
    title: 'Переглянути зміни з ізольованого середовища',
    add: 'Додано', modify: 'Змінено', delete: 'Видалено'
  }
};

export function projectReviewLabels(language: UiLanguage): ReviewLabels {
  return labels[language];
}
