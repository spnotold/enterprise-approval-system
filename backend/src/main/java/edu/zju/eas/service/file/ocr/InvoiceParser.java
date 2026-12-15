package edu.zju.eas.service.file.ocr;

import java.math.BigDecimal;
import java.text.Normalizer;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.format.ResolverStyle;
import java.util.Locale;
import java.util.function.Function;
import java.util.regex.Pattern;

/** 只从有明确标签的字段取值，不把税号、发票代码、单价或最大的数字猜成结果。 */
final class InvoiceParser {
    private static final Pattern NUMBER_LABEL = Pattern.compile(
            "(?i)发票(?:号码?|编号)|票据(?:号码?|编号)|(?<![a-z])(?:invoice|receipt) *(?:number|no\\.?|id|(?=[:#]))");
    private static final Pattern NUMBER = Pattern.compile(
            "(?i)(\\d(?: ?\\d){3,19}|[a-z0-9][a-z0-9/-]{2,30}[a-z0-9])(?![a-z0-9/-]| \\d)");
    private static final Pattern ISSUE_DATE = Pattern.compile(
            "(?i)开票(?:日期|时间)|发票日期|交易日期|发生日期|invoice date|issue date|date of issue|date issued");
    private static final Pattern DATE_LABEL = Pattern.compile(
            "(?im)^ *(?:日期|date)|(?<!due )(?<![a-z])date *:|(?<!\\p{IsHan})日期");
    private static final Pattern DATE = Pattern.compile(
            "((?:19|20)\\d{2}) *[-./年] *(\\d{1,2}) *[-./月] *(\\d{1,2})(?!\\d)");

    private static final Pattern ENGLISH_DATE = Pattern.compile(
            "(?i)(?:[a-z]{3,9} \\d{1,2}|\\d{1,2} [a-z]{3,9}),? \\d{4}(?!\\d)");
    private static final DateTimeFormatter MONTH_DATE = new DateTimeFormatterBuilder().parseCaseInsensitive()
            .appendPattern("[MMM d uuuu][MMMM d uuuu][d MMM uuuu][d MMMM uuuu]")
            .toFormatter(Locale.ENGLISH).withResolverStyle(ResolverStyle.STRICT);

    // 优先找价税合计（可能跨过中文大写栏），再考虑单独的小写、普通合计、金额。
    private static final Pattern GROSS = Pattern.compile(
            "(?i)价税合计(?:[^\\d+¥$-]{0,64}?小写 *[)〉]?)?|(?<!不)含税(?:合计|总?金额)|(?<![a-z])"
                    + "(?:grand total|invoice total|amount due|total due|total (?:incl\\.?|including) tax)(?![a-z])");
    private static final Pattern SMALL = Pattern.compile("小写 *[)〉]?");
    private static final Pattern TOTAL = Pattern.compile(
            "(?i)实付(?:金额)?|应付(?:金额)?|总计|总金额|(?<!不含税)(?<!税额)合计(?:金额)?|"
                    + "(?<![a-z])(?<!sub )(?<!tax )total(?: amount)?(?![a-z])");
    private static final Pattern AMOUNT = Pattern.compile("(?im)^ *(?:金额|amount)");
    private static final Pattern MONEY = Pattern.compile("(?i)(?:人民币|RMB|CNY|USD)? *[¥$]? *"
            + "((?:\\d{1,3}(?:,\\d{3}){1,3}|\\d{1,12})(?:\\.\\d{1,2})?)(?![a-z.,/\\d]| *[\\d¥$%+-])");
    private static final Pattern SEPARATOR = Pattern.compile(" *[:#]? *(?:\\n *)?");

    private InvoiceParser() {
    }

    static InvoiceOcrResult parse(String raw) {
        String text = raw.strip();
        String normalized = Normalizer.normalize(text, Normalizer.Form.NFKC)
                .replaceAll("\\R+", "\n").replaceAll("\\h+", " ")
                .replaceAll("(?<=\\p{IsHan}) (?=\\p{IsHan})", "");
        int end = text.offsetByCodePoints(0, Math.min(2000, text.codePointCount(0, text.length())));
        return new InvoiceOcrResult(
                field(normalized, InvoiceParser::number, NUMBER_LABEL),
                field(normalized, InvoiceParser::date, ISSUE_DATE, DATE_LABEL),
                field(normalized, InvoiceParser::cents, GROSS, SMALL, TOTAL, AMOUNT),
                text.substring(0, end));
    }

    /** 只在优先级最高的标签组内取唯一值；遇到多张不同票据或不合法的合计，不猜测、不降级。 */
    private static <T> T field(String text, Function<String, T> parse, Pattern... labels) {
        for (Pattern label : labels) {
            var matcher = label.matcher(text);
            boolean found = false;
            T result = null;
            while (matcher.find()) {
                found = true;
                String tail = text.substring(matcher.end(), Math.min(text.length(), matcher.end() + 100));
                T candidate = parse.apply(SEPARATOR.matcher(tail).replaceFirst(""));
                if (result != null && candidate != null && !result.equals(candidate)) return null;
                if (candidate != null) result = candidate;
            }
            if (found) return result;
        }
        return null;
    }

    private static String number(String tail) {
        var match = NUMBER.matcher(tail);
        if (!match.lookingAt()) return null;
        String value = match.group(1).replace(" ", "");
        if (value.chars().noneMatch(Character::isDigit) || value.matches("\\d{21,}")) return null;
        return value;
    }

    private static String date(String tail) {
        try {
            var match = DATE.matcher(tail);
            if (!match.lookingAt()) {
                var english = ENGLISH_DATE.matcher(tail);
                return english.lookingAt() ? LocalDate.parse(english.group().replace(",", ""), MONTH_DATE).toString() : null;
            }
            return LocalDate.of(Integer.parseInt(match.group(1)), Integer.parseInt(match.group(2)),
                    Integer.parseInt(match.group(3))).toString();
        } catch (DateTimeException e) {
            return null;
        }
    }

    private static Long cents(String tail) {
        var match = MONEY.matcher(tail.replaceAll("(?<=\\d) *([.,]) *(?=\\d)", "$1"));
        if (!match.lookingAt()) return null;
        long cents = new BigDecimal(match.group(1).replace(",", ""))
                .movePointRight(2).longValueExact();
        return cents > 0 ? cents : null;
    }
}
