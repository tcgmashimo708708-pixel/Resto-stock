"use client";

import { useState, useEffect } from "react";
import { format, subMonths, startOfMonth, endOfMonth } from "date-fns";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Search, UtensilsCrossed, Package } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

type MonthlySnackSummary = {
    menu_item_id: string;
    name: string;
    is_active: boolean;
    monthlyData: Record<string, number>; // "YYYY-MM" -> quantity
    averageMonthly: number;
};

type MonthlyIngredientUsage = {
    ingredient_id: string;
    name: string;
    unit: string;
    monthlyUsage: number; // 月平均使用量
    contributingMenus: { name: string; portionQty: number; ingredientQty: number }[];
};

export default function SnackPortionsPage() {
    const defaultStart = format(subMonths(new Date(), 3), "yyyy-MM-dd");
    const defaultEnd = format(new Date(), "yyyy-MM-dd");

    const [startDate, setStartDate] = useState(defaultStart);
    const [endDate, setEndDate] = useState(defaultEnd);
    const [isLoading, setIsLoading] = useState(false);

    const [snackSummaries, setSnackSummaries] = useState<MonthlySnackSummary[]>([]);
    const [ingredientUsages, setIngredientUsages] = useState<MonthlyIngredientUsage[]>([]);
    const [periodMonths, setPeriodMonths] = useState(0);
    const [hasResult, setHasResult] = useState(false);

    const calculate = async () => {
        if (!startDate || !endDate || startDate > endDate) {
            toast.error("期間を正しく指定してください");
            return;
        }

        setIsLoading(true);
        setHasResult(false);

        try {
            // 1. 軽食カテゴリのメニュー一覧を取得（販売終了含む）
            const { data: menus, error: menusError } = await supabase
                .from("menu_items")
                .select("id, name, is_active")
                .eq("category", "軽食");

            if (menusError) throw menusError;
            if (!menus || menus.length === 0) {
                toast.warning("軽食カテゴリのメニューが登録されていません");
                setIsLoading(false);
                return;
            }

            const menuIds = menus.map(m => m.id);

            // 2. 指定期間の売上データを取得（軽食のみ）
            const { data: sales, error: salesError } = await supabase
                .from("daily_sales")
                .select("menu_item_id, quantity_sold, date")
                .in("menu_item_id", menuIds)
                .gte("date", startDate)
                .lte("date", endDate);

            if (salesError) throw salesError;

            // 3. レシピと食材を取得
            const [recipesRes, ingredientsRes] = await Promise.all([
                supabase
                    .from("recipes")
                    .select("menu_item_id, ingredient_id, quantity_required")
                    .in("menu_item_id", menuIds),
                supabase
                    .from("ingredients")
                    .select("id, name, unit")
                    .eq("is_active", true),
            ]);

            if (recipesRes.error) throw recipesRes.error;
            if (ingredientsRes.error) throw ingredientsRes.error;

            // 4. 対象期間の月数を計算
            // 開始月〜終了月のユニークな月を数える
            const allMonths = new Set<string>();
            (sales || []).forEach(s => {
                allMonths.add(s.date.substring(0, 7)); // "YYYY-MM"
            });
            // 売上がなくても期間内の月は含める
            const start = new Date(startDate);
            const end = new Date(endDate);
            let cur = startOfMonth(start);
            while (cur <= endOfMonth(end)) {
                allMonths.add(format(cur, "yyyy-MM"));
                cur = startOfMonth(subMonths(cur, -1)); // 1ヶ月進める
            }
            const totalMonths = Math.max(1, allMonths.size);
            setPeriodMonths(totalMonths);

            // 5. メニュー別・月別の販売数を集計
            const salesByMenuByMonth: Record<string, Record<string, number>> = {};
            menuIds.forEach(id => { salesByMenuByMonth[id] = {}; });

            (sales || []).forEach(s => {
                const month = s.date.substring(0, 7);
                if (!salesByMenuByMonth[s.menu_item_id]) salesByMenuByMonth[s.menu_item_id] = {};
                salesByMenuByMonth[s.menu_item_id][month] =
                    (salesByMenuByMonth[s.menu_item_id][month] || 0) + s.quantity_sold;
            });

            // 6. 月平均を計算
            const summaries: MonthlySnackSummary[] = menus
                .map(menu => {
                    const monthlyData = salesByMenuByMonth[menu.id] || {};
                    const totalQty = Object.values(monthlyData).reduce((a, b) => a + b, 0);
                    const averageMonthly = totalQty / totalMonths;
                    return {
                        menu_item_id: menu.id,
                        name: menu.name,
                        is_active: menu.is_active,
                        monthlyData,
                        averageMonthly,
                    };
                })
                .filter(s => s.averageMonthly > 0)
                .sort((a, b) => b.averageMonthly - a.averageMonthly);

            setSnackSummaries(summaries);

            // 7. 食材ごとの月平均使用量を計算
            const ingredientMap = new Map<string, { name: string; unit: string }>();
            (ingredientsRes.data || []).forEach(ing => {
                ingredientMap.set(ing.id, { name: ing.name, unit: ing.unit });
            });

            // 食材ID -> { 月平均使用量, 寄与メニュー情報 }
            const usageMap = new Map<string, {
                monthlyUsage: number;
                contributingMenus: { name: string; portionQty: number; ingredientQty: number }[];
            }>();

            (recipesRes.data || []).forEach(recipe => {
                const menuSummary = summaries.find(s => s.menu_item_id === recipe.menu_item_id);
                if (!menuSummary) return;

                const monthlyPortions = menuSummary.averageMonthly;
                const monthlyIngredientUsage = monthlyPortions * recipe.quantity_required;

                const existing = usageMap.get(recipe.ingredient_id);
                if (existing) {
                    existing.monthlyUsage += monthlyIngredientUsage;
                    existing.contributingMenus.push({
                        name: menuSummary.name,
                        portionQty: monthlyPortions,
                        ingredientQty: monthlyIngredientUsage,
                    });
                } else {
                    usageMap.set(recipe.ingredient_id, {
                        monthlyUsage: monthlyIngredientUsage,
                        contributingMenus: [{
                            name: menuSummary.name,
                            portionQty: monthlyPortions,
                            ingredientQty: monthlyIngredientUsage,
                        }],
                    });
                }
            });

            const ingredientUsageList: MonthlyIngredientUsage[] = [];
            usageMap.forEach((usage, ingId) => {
                const ing = ingredientMap.get(ingId);
                if (!ing) return;
                ingredientUsageList.push({
                    ingredient_id: ingId,
                    name: ing.name,
                    unit: ing.unit,
                    monthlyUsage: usage.monthlyUsage,
                    contributingMenus: usage.contributingMenus.sort((a, b) => b.ingredientQty - a.ingredientQty),
                });
            });

            ingredientUsageList.sort((a, b) => b.monthlyUsage - a.monthlyUsage);
            setIngredientUsages(ingredientUsageList);
            setHasResult(true);

        } catch (e) {
            console.error(e);
            toast.error("集計に失敗しました");
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        calculate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const fmtQty = (n: number) =>
        Number.isInteger(n) ? n.toLocaleString() : n.toFixed(1);

    return (
        <div className="space-y-6 max-w-5xl mx-auto">
            <div>
                <h2 className="text-3xl font-bold tracking-tight">軽食 月別提供数 &amp; 食材使用量</h2>
                <p className="text-muted-foreground">
                    過去の売上データとレシピから、1ヶ月あたりの目安提供数と食材使用量を算出します。
                </p>
            </div>

            {/* 期間指定 */}
            <Card>
                <CardHeader className="bg-muted/50 pb-4">
                    <CardTitle className="text-lg">集計期間の指定</CardTitle>
                    <CardDescription>期間を広げるほど平均の精度が上がります。</CardDescription>
                </CardHeader>
                <CardContent className="pt-4 flex flex-col sm:flex-row gap-4 items-center">
                    <div className="flex items-center gap-2 w-full sm:w-auto">
                        <Input
                            type="date"
                            value={startDate}
                            onChange={(e) => setStartDate(e.target.value)}
                            className="w-full sm:w-40"
                        />
                        <span>〜</span>
                        <Input
                            type="date"
                            value={endDate}
                            onChange={(e) => setEndDate(e.target.value)}
                            className="w-full sm:w-40"
                        />
                    </div>
                    <Button onClick={calculate} disabled={isLoading} className="w-full sm:w-auto gap-2">
                        <Search className="w-4 h-4" />
                        {isLoading ? "集計中..." : "集計する"}
                    </Button>
                </CardContent>
            </Card>

            {hasResult && (
                <>
                    {/* 集計期間サマリ */}
                    <div className="text-sm text-muted-foreground px-1">
                        集計期間: {startDate} 〜 {endDate}（約 <strong>{periodMonths}</strong> ヶ月分のデータをもとに算出）
                    </div>

                    {/* 軽食メニュー別 月平均提供数 */}
                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2">
                                <UtensilsCrossed className="w-5 h-5 text-primary" />
                                軽食メニュー別 月平均提供数
                            </CardTitle>
                            <CardDescription>
                                期間内の月数で割った1ヶ月あたりの目安提供数です。
                            </CardDescription>
                        </CardHeader>
                        <CardContent>
                            {snackSummaries.length === 0 ? (
                                <div className="text-center py-8 text-muted-foreground">
                                    指定期間に軽食の売上データがありません
                                </div>
                            ) : (
                                <>
                                    {/* PC テーブル */}
                                    <div className="hidden md:block">
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead>メニュー名</TableHead>
                                                    <TableHead className="text-right bg-primary/10 font-bold">月平均提供数</TableHead>
                                                    {Array.from(
                                                        new Set(
                                                            snackSummaries.flatMap(s => Object.keys(s.monthlyData))
                                                        )
                                                    ).sort().map(month => (
                                                        <TableHead key={month} className="text-right text-xs">{month}</TableHead>
                                                    ))}
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {snackSummaries.map(item => {
                                                    const months = Array.from(
                                                        new Set(snackSummaries.flatMap(s => Object.keys(s.monthlyData)))
                                                    ).sort();
                                                    return (
                                                        <TableRow key={item.menu_item_id}>
                                                            <TableCell className="font-medium">
                                                                {item.name}
                                                                {!item.is_active && (
                                                                    <Badge variant="destructive" className="ml-2 text-[10px] px-1.5 py-0 h-4">販売終了</Badge>
                                                                )}
                                                            </TableCell>
                                                            <TableCell className="text-right font-bold text-primary bg-primary/5">
                                                                {fmtQty(item.averageMonthly)} 食
                                                            </TableCell>
                                                            {months.map(month => (
                                                                <TableCell key={month} className="text-right text-muted-foreground text-sm">
                                                                    {item.monthlyData[month] != null ? item.monthlyData[month] : "—"}
                                                                </TableCell>
                                                            ))}
                                                        </TableRow>
                                                    );
                                                })}
                                            </TableBody>
                                        </Table>
                                    </div>

                                    {/* モバイルカード */}
                                    <div className="md:hidden flex flex-col gap-3">
                                        {snackSummaries.map(item => (
                                            <div key={item.menu_item_id} className="border rounded-xl p-4 shadow-sm bg-card">
                                                <div className="flex items-center justify-between gap-2">
                                                    <div>
                                                        <div className="font-bold text-lg">
                                                            {item.name}
                                                            {!item.is_active && (
                                                                <Badge variant="destructive" className="ml-2 text-[10px] px-1.5 py-0 h-4">販売終了</Badge>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <div className="text-right shrink-0">
                                                        <div className="text-xs text-muted-foreground">月平均</div>
                                                        <div className="font-bold text-xl text-primary">{fmtQty(item.averageMonthly)} 食</div>
                                                    </div>
                                                </div>
                                                {Object.keys(item.monthlyData).length > 0 && (
                                                    <div className="mt-3 pt-3 border-t flex flex-wrap gap-2">
                                                        {Object.entries(item.monthlyData).sort().map(([month, qty]) => (
                                                            <div key={month} className="text-xs bg-muted rounded px-2 py-1">
                                                                <span className="text-muted-foreground">{month}: </span>
                                                                <span className="font-medium">{qty}食</span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </>
                            )}
                        </CardContent>
                    </Card>

                    {/* 食材別 月平均使用量 */}
                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2">
                                <Package className="w-5 h-5 text-primary" />
                                食材別 月平均使用量（目安）
                            </CardTitle>
                            <CardDescription>
                                月平均提供数 × レシピの必要量で算出した1ヶ月あたりの目安使用量です。
                            </CardDescription>
                        </CardHeader>
                        <CardContent>
                            {ingredientUsages.length === 0 ? (
                                <div className="text-center py-8 text-muted-foreground">
                                    レシピが登録されているメニューの売上データがありません
                                </div>
                            ) : (
                                <>
                                    {/* PC テーブル */}
                                    <div className="hidden md:block">
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead>食材名</TableHead>
                                                    <TableHead>単位</TableHead>
                                                    <TableHead className="text-right bg-primary/10 font-bold">月平均使用量</TableHead>
                                                    <TableHead>使用メニューの内訳</TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {ingredientUsages.map(ing => (
                                                    <TableRow key={ing.ingredient_id}>
                                                        <TableCell className="font-bold">{ing.name}</TableCell>
                                                        <TableCell className="text-muted-foreground">{ing.unit}</TableCell>
                                                        <TableCell className="text-right font-bold text-primary bg-primary/5">
                                                            {fmtQty(ing.monthlyUsage)} {ing.unit}
                                                        </TableCell>
                                                        <TableCell>
                                                            <div className="flex flex-wrap gap-1">
                                                                {ing.contributingMenus.map((m, i) => (
                                                                    <span key={i} className="text-xs bg-muted rounded px-2 py-0.5">
                                                                        {m.name}: {fmtQty(m.ingredientQty)}{ing.unit}
                                                                    </span>
                                                                ))}
                                                            </div>
                                                        </TableCell>
                                                    </TableRow>
                                                ))}
                                            </TableBody>
                                        </Table>
                                    </div>

                                    {/* モバイルカード */}
                                    <div className="md:hidden flex flex-col gap-3">
                                        {ingredientUsages.map(ing => (
                                            <div key={ing.ingredient_id} className="border rounded-xl p-4 shadow-sm bg-card">
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="font-bold text-lg">{ing.name}</div>
                                                    <div className="text-right shrink-0">
                                                        <div className="text-xs text-muted-foreground">月平均使用量</div>
                                                        <div className="font-bold text-xl text-primary">
                                                            {fmtQty(ing.monthlyUsage)} {ing.unit}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="mt-3 pt-3 border-t flex flex-wrap gap-2">
                                                    {ing.contributingMenus.map((m, i) => (
                                                        <div key={i} className="text-xs bg-muted rounded px-2 py-1">
                                                            <span className="text-muted-foreground">{m.name}: </span>
                                                            <span className="font-medium">{fmtQty(m.ingredientQty)}{ing.unit}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </>
                            )}
                        </CardContent>
                    </Card>

                    <div className="text-sm text-center text-muted-foreground pb-4">
                        💡 食材の発注量の目安として「食材管理」や「ABC分析」の発注点設定にもご活用ください。
                    </div>
                </>
            )}

            {!hasResult && !isLoading && (
                <div className="text-center p-12 text-muted-foreground border rounded-xl bg-card">
                    期間を指定して「集計する」をクリックしてください。
                </div>
            )}
        </div>
    );
}
